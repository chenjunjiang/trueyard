import { Receiver } from "@upstash/qstash";
import { Resend } from "resend";
import {
  getSql,
  isValidUuid,
  markRenderFailedAndRefundCredit,
  recordDailyCostAtomic,
  type RenderRow,
} from "../../../../lib/db.ts";
import {
  createImageProvider,
  ImageProviderError,
  type ImageProvider,
} from "../../../../lib/image-provider.ts";
import {
  createWatermarkedPreview,
  deleteObjectKeys,
  getObjectBuffer,
  putObjectBuffer,
  stripExifMetadata,
} from "../../../../lib/r2.ts";

/** Vercel Fluid Compute 最大运行时间 300s，保障长耗时生图与静默重试不被实例回收打断。 */
export const maxDuration = 300;

/** 免费层建单时已预占的单次生图预算（微美元），与 /api/renders 保持一致。 */
const FREE_RENDER_RESERVE_MICROS = Math.max(
  1,
  Number(process.env.FREE_RENDER_RESERVE_MICROS || 30_000)
);

export interface WorkerDeps {
  claimQueuedRender: (renderId: string) => Promise<RenderRow | null>;
  getObjectBuffer: (key: string) => Promise<Buffer>;
  stripExifMetadata: (buffer: Buffer) => Promise<Buffer>;
  imageProvider: ImageProvider;
  createWatermarkedPreview: (buffer: Buffer, label?: string) => Promise<Buffer>;
  putObjectBuffer: (input: {
    key: string;
    body: Buffer;
    contentType: string;
  }) => Promise<void>;
  deleteObjectKeys?: (keys: string[]) => Promise<number>;
  recordDailyCost: (tier: "free" | "paid", costMicros: number) => Promise<unknown>;
  markRenderSucceeded: (params: {
    renderId: string;
    sourceR2Key?: string;
    hdR2Key: string;
    previewR2Key: string;
    costMicros: number;
  }) => Promise<boolean | void>;
  markRenderFailedAndRefundCredit: (renderId: string, errorCode: string) => Promise<boolean>;
  getUserEmail: (userId: string) => Promise<string | null>;
  sendReadyEmail: (params: {
    email: string;
    renderId: string;
    usdaZone: string;
    isFreePreview: boolean;
  }) => Promise<void>;
}

export interface ProcessRenderJobResult {
  ok: boolean;
  skipped?: boolean;
  status?: "succeeded" | "failed";
  errorCode?: string;
}

/** 将内部异常收敛为脱敏错误码，绝不将第三方供应商原始堆栈写入 DB 或暴露给用户。 */
function toSanitizedErrorCode(err: unknown): string {
  if (err instanceof ImageProviderError) {
    return err.code;
  }
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError" || /timeout/i.test(err.message)) {
      return "UPSTREAM_TIMEOUT";
    }
    if (/R2 object|NoSuchKey|empty/i.test(err.message)) {
      return "SOURCE_IMAGE_ERROR";
    }
  }
  return "RENDER_PROCESSING_FAILED";
}

async function sendPreviewReadyEmailDefault(params: {
  email: string;
  renderId: string;
  usdaZone: string;
  isFreePreview: boolean;
}): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) return;

  const from = process.env.RESEND_FROM_EMAIL?.trim() || "TrueYard <noreply@trueyardai.com>";
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://trueyardai.com")
    .trim()
    .replace(/\/+$/, "");
  const resultUrl = `${siteUrl}/result/${params.renderId}`;
  const resend = new Resend(apiKey);

  await resend.emails.send({
    from,
    to: params.email,
    subject: params.isFreePreview
      ? `Your TrueYard Zone ${params.usdaZone} preview is ready`
      : `Your TrueYard Zone ${params.usdaZone} HD redesign is ready`,
    html: `<p>Your landscape redesign for USDA Zone <strong>${params.usdaZone}</strong> is ready to view.</p><p><a href="${resultUrl}">Open your TrueYard result</a></p>`,
  });
}

function createDefaultWorkerDeps(): WorkerDeps {
  return {
    async claimQueuedRender(renderId) {
      if (!isValidUuid(renderId)) return null;
      const sql = getSql();
      const rows = await sql`
        UPDATE renders
        SET status = 'processing',
            updated_at = NOW()
        WHERE id = ${renderId}
          AND status = 'queued'
          AND deleted_at IS NULL
        RETURNING *
      `;
      return rows.length ? (rows[0] as unknown as RenderRow) : null;
    },
    getObjectBuffer,
    stripExifMetadata,
    imageProvider: createImageProvider(),
    createWatermarkedPreview,
    putObjectBuffer,
    deleteObjectKeys,
    recordDailyCost: (tier, costMicros) => recordDailyCostAtomic(tier, costMicros),
    async markRenderSucceeded(params) {
      const sql = getSql();
      const rows = await sql`
        UPDATE renders
        SET status = 'succeeded',
            source_r2_key = COALESCE(${params.sourceR2Key ?? null}, source_r2_key),
            hd_r2_key = ${params.hdR2Key},
            preview_r2_key = ${params.previewR2Key},
            cost_micros = ${params.costMicros},
            error_code = NULL,
            updated_at = NOW()
        WHERE id = ${params.renderId}
          AND status = 'processing'
          AND deleted_at IS NULL
        RETURNING id
      `;
      return rows.length > 0;
    },
    markRenderFailedAndRefundCredit,
    async getUserEmail(userId) {
      const sql = getSql();
      const rows = await sql`
        SELECT email FROM users
        WHERE id = ${userId} AND deleted_at IS NULL
        LIMIT 1
      `;
      return rows.length ? String(rows[0].email) : null;
    },
    sendReadyEmail: sendPreviewReadyEmailDefault,
  };
}

/**
 * 可测核心 Worker：
 * 原子抢占 queued -> processing；剥离 EXIF；调 ImageProvider（静默重试 1 次）；
 * 保存 2K 高清图 + 768px 水印预览图；记成本账本；置 succeeded 并发送就绪邮件；
 * 若最终失败则自动退还免费资格或付费次数。
 */
export async function processRenderJob(
  renderId: string,
  deps: WorkerDeps = createDefaultWorkerDeps()
): Promise<ProcessRenderJobResult> {
  const render = await deps.claimQueuedRender(renderId);
  if (!render) {
    return { ok: true, skipped: true };
  }

  try {
    // 1. 拉取 R2 原图并立即剥离 EXIF/GPS 元数据，写回用户隔离目录
    const originalSourceKey = render.source_r2_key;
    const rawSource = await deps.getObjectBuffer(originalSourceKey);
    const cleanSource = await deps.stripExifMetadata(rawSource);
    const prefix = render.order_id ? "paid" : "free";
    const cleanSourceKey = `${prefix}/${render.user_id}/${render.id}_src.jpg`;
    await deps.putObjectBuffer({
      key: cleanSourceKey,
      body: cleanSource,
      contentType: "image/jpeg",
    });

    // 2. 调用 ImageProvider，失败静默重试 1 次（单次调用内已含主 -> 备降级）
    let generated;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        generated = await deps.imageProvider.generateRedesign({
          imageBuffer: cleanSource,
          usdaZone: render.usda_zone,
          spaceType: render.space_type,
          styleSlug: render.style_slug,
          lowMaintenance: render.low_maintenance,
          diyBudget: render.diy_budget,
          variationSeed: render.free_rerender_used ? attempt + 2 : undefined,
        });
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!generated) {
      throw lastErr ?? new Error("Image generation failed after retry");
    }

    // 3. 保存 2K 高清原图与 768px 轻水印预览图到私有桶
    const hdR2Key = `${prefix}/${render.user_id}/${render.id}_hd.jpg`;
    const previewR2Key = `${prefix}/${render.user_id}/${render.id}_preview.jpg`;
    const previewBuffer = await deps.createWatermarkedPreview(generated.imageBuffer);

    await Promise.all([
      deps.putObjectBuffer({
        key: hdR2Key,
        body: generated.imageBuffer,
        contentType: "image/jpeg",
      }),
      deps.putObjectBuffer({
        key: previewR2Key,
        body: previewBuffer,
        contentType: "image/jpeg",
      }),
    ]);

    // 4. 记入分层日费用账本并更新任务为 succeeded（校验 deleted_at IS NULL）
    // 免费层建单时已预占 FREE_RENDER_RESERVE_MICROS（默认 30_000），此处仅补记超出预占的差额，杜绝双倍计费
    if (render.is_free_preview) {
      const deltaMicros = Math.max(0, generated.costMicros - FREE_RENDER_RESERVE_MICROS);
      if (deltaMicros > 0) {
        await deps.recordDailyCost("free", deltaMicros);
      }
    } else {
      await deps.recordDailyCost("paid", generated.costMicros);
    }
    const marked = await deps.markRenderSucceeded({
      renderId: render.id,
      sourceR2Key: cleanSourceKey,
      hdR2Key,
      previewR2Key,
      costMicros: generated.costMicros,
    });

    // 剥 EXIF 写回成功后，尽力清理 free/tmp/ 临时原图（失败不阻断）
    if (
      originalSourceKey.startsWith("free/tmp/") &&
      originalSourceKey !== cleanSourceKey &&
      deps.deleteObjectKeys
    ) {
      try {
        await deps.deleteObjectKeys([originalSourceKey]);
      } catch {
        // 临时文件清理失败由 Cron 兜底
      }
    }

    // 若任务在处理期间已被 CCPA 删号标记删除，则跳过发信
    if (marked === false) {
      return { ok: true, skipped: true };
    }

    // 5. 发送就绪通知邮件（邮件失败不影响生图成功态）
    try {
      const email = await deps.getUserEmail(render.user_id);
      if (email) {
        await deps.sendReadyEmail({
          email,
          renderId: render.id,
          usdaZone: render.usda_zone,
          isFreePreview: render.is_free_preview,
        });
      }
    } catch {
      // 忽略邮件瞬时故障，用户仍可通过轮询与 /projects 找回结果
    }

    return { ok: true, status: "succeeded" };
  } catch (err) {
    const errorCode = toSanitizedErrorCode(err);
    await deps.markRenderFailedAndRefundCredit(render.id, errorCode);
    return { ok: false, status: "failed", errorCode };
  }
}

/** 校验 Upstash QStash 签名（生产环境未配置密钥时 Fail-Closed 拒绝）。 */
export async function verifyQStashSignatureIfConfigured(
  req: Request,
  rawBody: string
): Promise<boolean> {
  const currentSigningKey = process.env.QSTASH_CURRENT_SIGNING_KEY?.trim();
  const nextSigningKey = process.env.QSTASH_NEXT_SIGNING_KEY?.trim();

  if (!currentSigningKey && !nextSigningKey) {
    return process.env.NODE_ENV !== "production";
  }

  const signature = req.headers.get("upstash-signature") || "";
  if (!signature) return false;

  const receiver = new Receiver({
    currentSigningKey: currentSigningKey || nextSigningKey || "",
    nextSigningKey: nextSigningKey || currentSigningKey || "",
  });

  try {
    return await receiver.verify({
      signature,
      body: rawBody,
      url: req.url,
    });
  } catch {
    return false;
  }
}

export async function POST(req: Request): Promise<Response> {
  const rawBody = await req.text();
  const signatureOk = await verifyQStashSignatureIfConfigured(req, rawBody);
  if (!signatureOk) {
    return Response.json(
      { code: "INVALID_SIGNATURE", message: "Unauthorized worker request." },
      { status: 401 }
    );
  }

  let payload: { renderId?: string };
  try {
    payload = JSON.parse(rawBody) as { renderId?: string };
  } catch {
    return Response.json(
      { code: "INVALID_JSON", message: "Invalid JSON payload." },
      { status: 400 }
    );
  }

  const renderId = (payload.renderId ?? "").trim();
  if (!isValidUuid(renderId)) {
    return Response.json(
      { code: "INVALID_RENDER_ID", message: "Invalid renderId." },
      { status: 400 }
    );
  }

  const result = await processRenderJob(renderId);
  return Response.json(result, { status: 200 });
}
