import { Resend } from "resend";
import { getSql, isValidUuid, type PlanCode } from "../../../../lib/db.ts";
import { copyObjectWithVerify } from "../../../../lib/r2.ts";
import {
  PAID_ORDER_RETENTION_DAYS,
  PLAN_CATALOG,
  decodeOrderMerchantExternalId,
  isValidPlanCode,
  verifyWaffoWebhookWithEnvKeys,
} from "../../../../lib/waffo.ts";

const PAYMENT_COMPLETED_EVENTS = new Set([
  "order.completed",
  "payment.succeeded",
  "checkout.completed",
]);

const REFUND_SUCCEEDED_EVENTS = new Set([
  "refund.succeeded",
  "order.refunded",
  "charge.refunded",
]);

export interface InsertedOrderRecord {
  id: string;
  userId: string;
  morOrderId: string;
  planCode: PlanCode;
  amountCents: number;
  designsTotal: number;
  expiresAt: string;
}

export interface RenderMigrationTarget {
  id: string;
  user_id: string;
  source_r2_key: string;
  preview_r2_key: string | null;
  hd_r2_key: string | null;
}

export interface WaffoWebhookDeps {
  verifySignature?: (
    rawBody: string,
    signatureHeader: string | null | undefined,
    nowMs?: number
  ) => Promise<boolean>;
  insertOrderIdempotent?: (input: {
    userId: string;
    morOrderId: string;
    planCode: PlanCode;
    amountCents: number;
    designsTotal: number;
    expiresAt: Date;
  }) => Promise<InsertedOrderRecord | null>;
  findRenderForMigration?: (
    renderId: string,
    userId: string
  ) => Promise<RenderMigrationTarget | null>;
  copyObjectWithVerify?: (
    sourceKey: string,
    destinationKey: string
  ) => Promise<{ verified: boolean; contentLength: number }>;
  markRenderPaid?: (input: {
    renderId: string;
    userId: string;
    orderId: string;
    sourceR2Key: string;
    previewR2Key: string | null;
    hdR2Key: string | null;
    expiresAt: Date;
  }) => Promise<void>;
  findUserEmail?: (userId: string) => Promise<string | null>;
  sendReceiptEmail?: (input: {
    to: string;
    morOrderId: string;
    planName: string;
    amountCents: number;
    designsTotal: number;
    projectsUrl: string;
  }) => Promise<void>;
  markOrderRefundedIdempotent?: (morOrderId: string) => Promise<boolean>;
  now?: () => Date;
  siteUrl?: string;
}

export interface WaffoWebhookResult {
  status: number;
  body: Record<string, unknown>;
}

/** 将 free/ 前缀的 R2 对象键映射为受 180 天保护的 paid/ 前缀键。 */
export function mapFreeKeyToPaidKey(key: string, userId: string): string {
  if (!key.startsWith("free/")) {
    return key;
  }
  const rest = key.slice("free/".length);
  if (rest.startsWith("tmp/")) {
    return `paid/${userId}/${rest.slice("tmp/".length)}`;
  }
  if (rest.startsWith(`${userId}/`)) {
    return `paid/${rest}`;
  }
  return `paid/${userId}/${rest}`;
}

/** 默认幂等入账实现：按 mor_order_id 唯一约束执行 ON CONFLICT DO NOTHING。 */
async function defaultInsertOrderIdempotent(input: {
  userId: string;
  morOrderId: string;
  planCode: PlanCode;
  amountCents: number;
  designsTotal: number;
  expiresAt: Date;
}): Promise<InsertedOrderRecord | null> {
  const sql = getSql();
  const rows = await sql`
    INSERT INTO orders (
      user_id,
      mor_provider,
      mor_order_id,
      plan_code,
      amount_cents,
      designs_total,
      designs_remaining,
      status,
      expires_at
    )
    VALUES (
      ${input.userId},
      'waffo',
      ${input.morOrderId},
      ${input.planCode},
      ${input.amountCents},
      ${input.designsTotal},
      ${input.designsTotal},
      'paid',
      ${input.expiresAt.toISOString()}::timestamptz
    )
    ON CONFLICT (mor_order_id) DO NOTHING
    RETURNING id, user_id, mor_order_id, plan_code, amount_cents, designs_total, expires_at
  `;

  if (!rows.length) {
    return null;
  }
  const row = rows[0];
  return {
    id: String(row.id),
    userId: String(row.user_id),
    morOrderId: String(row.mor_order_id),
    planCode: row.plan_code as PlanCode,
    amountCents: Number(row.amount_cents),
    designsTotal: Number(row.designs_total),
    expiresAt: new Date(row.expires_at as string).toISOString(),
  };
}

/** 查询待迁移至 paid/ 前缀的生图记录（强制校验归属用户且未删除）。 */
async function defaultFindRenderForMigration(
  renderId: string,
  userId: string
): Promise<RenderMigrationTarget | null> {
  if (!isValidUuid(renderId) || !isValidUuid(userId)) return null;
  const sql = getSql();
  const rows = await sql`
    SELECT id, user_id, source_r2_key, preview_r2_key, hd_r2_key
    FROM renders
    WHERE id = ${renderId}
      AND user_id = ${userId}
      AND deleted_at IS NULL
    LIMIT 1
  `;
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: String(r.id),
    user_id: String(r.user_id),
    source_r2_key: String(r.source_r2_key),
    preview_r2_key: r.preview_r2_key ? String(r.preview_r2_key) : null,
    hd_r2_key: r.hd_r2_key ? String(r.hd_r2_key) : null,
  };
}

/** 更新已迁移的生图记录为付费解锁态与 180 天保留期。 */
async function defaultMarkRenderPaid(input: {
  renderId: string;
  userId: string;
  orderId: string;
  sourceR2Key: string;
  previewR2Key: string | null;
  hdR2Key: string | null;
  expiresAt: Date;
}): Promise<void> {
  const sql = getSql();
  await sql`
    UPDATE renders
    SET order_id = ${input.orderId},
        is_free_preview = FALSE,
        source_r2_key = ${input.sourceR2Key},
        preview_r2_key = ${input.previewR2Key},
        hd_r2_key = ${input.hdR2Key},
        expires_at = ${input.expiresAt.toISOString()}::timestamptz,
        updated_at = NOW()
    WHERE id = ${input.renderId}
      AND user_id = ${input.userId}
  `;
}

/** 查询用户邮箱用于发送收据邮件。 */
async function defaultFindUserEmail(userId: string): Promise<string | null> {
  if (!isValidUuid(userId)) return null;
  const sql = getSql();
  const rows = await sql`
    SELECT email FROM users WHERE id = ${userId} LIMIT 1
  `;
  return rows.length ? String(rows[0].email) : null;
}

/** 通过 Resend 发送含订单号与 /projects 找回链接的收据邮件。 */
async function defaultSendReceiptEmail(input: {
  to: string;
  morOrderId: string;
  planName: string;
  amountCents: number;
  designsTotal: number;
  projectsUrl: string;
}): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("RESEND_API_KEY is not configured.");
    }
    return;
  }

  const from = process.env.RESEND_FROM_EMAIL?.trim() || "TrueYard <hello@trueyard.app>";
  const amountFormatted = `$${(input.amountCents / 100).toFixed(2)}`;
  const resend = new Resend(apiKey);

  const { error } = await resend.emails.send({
    from,
    to: input.to,
    subject: `Your TrueYard Receipt (${input.morOrderId})`,
    text: [
      `Thank you for your TrueYard purchase!`,
      `Order ID: ${input.morOrderId}`,
      `Pack: ${input.planName} (${input.designsTotal} HD designs)`,
      `Amount Paid: ${amountFormatted} USD (one-time payment, no subscription)`,
      `Access your designs anytime: ${input.projectsUrl}`,
    ].join("\n"),
    html: `<p>Thank you for your TrueYard purchase!</p>
<p><strong>Order ID:</strong> ${input.morOrderId}<br/>
<strong>Pack:</strong> ${input.planName} (${input.designsTotal} HD designs)<br/>
<strong>Amount Paid:</strong> ${amountFormatted} USD (one-time payment)</p>
<p><a href="${input.projectsUrl}">Open My Projects</a> to download your 2K designs anytime over the next 180 days.</p>`,
  });

  if (error) {
    throw new Error(`Resend receipt email failed: ${error.message}`);
  }
}

/** 幂等标记订单为已退款并清零剩余额度。 */
async function defaultMarkOrderRefundedIdempotent(morOrderId: string): Promise<boolean> {
  const sql = getSql();
  const rows = await sql`
    UPDATE orders
    SET status = 'refunded',
        designs_remaining = 0
    WHERE mor_order_id = ${morOrderId}
      AND status <> 'refunded'
    RETURNING id
  `;
  return rows.length > 0;
}

/** 将单个 R2 对象由 free/ 迁移至 paid/ 并强制执行 HEAD 校验。 */
async function migrateSingleR2Key(
  key: string | null,
  userId: string,
  copyFn: (
    sourceKey: string,
    destinationKey: string
  ) => Promise<{ verified: boolean; contentLength: number }>
): Promise<string | null> {
  if (!key) return null;
  if (!key.startsWith("free/")) return key;

  const destKey = mapFreeKeyToPaidKey(key, userId);
  const verifyRes = await copyFn(key, destKey);
  if (!verifyRes.verified) {
    throw new Error(`R2 HEAD verification failed after copying ${key} -> ${destKey}`);
  }
  return destKey;
}

/**
 * 处理 Waffo Pancake 入站 Webhook 的核心逻辑（可独立单测）。
 * 支持支付完成幂等入账 + R2 free/->paid/ 保护迁移 + 收据邮件，以及退款事件幂等更新。
 */
export async function handleWaffoWebhook(
  rawBody: string,
  signatureHeader: string | null | undefined,
  deps: WaffoWebhookDeps = {}
): Promise<WaffoWebhookResult> {
  const now = (deps.now ?? (() => new Date()))();
  const verifySignature = deps.verifySignature ?? verifyWaffoWebhookWithEnvKeys;
  const sigValid = await verifySignature(rawBody, signatureHeader, now.getTime());
  if (!sigValid) {
    return {
      status: 401,
      body: {
        code: "INVALID_SIGNATURE",
        message: "Invalid or expired Waffo webhook signature.",
      },
    };
  }

  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawBody) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Webhook body must be a JSON object.");
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return {
      status: 400,
      body: {
        code: "INVALID_JSON",
        message: "Invalid webhook JSON payload.",
      },
    };
  }

  const data =
    payload.data && typeof payload.data === "object" && !Array.isArray(payload.data)
      ? (payload.data as Record<string, unknown>)
      : payload;

  const rawEventType =
    payload.event ?? payload.type ?? payload.eventType ?? data.event ?? data.type;
  const eventType = typeof rawEventType === "string" ? rawEventType.trim().toLowerCase() : "";

  if (PAYMENT_COMPLETED_EVENTS.has(eventType)) {
    const morOrderIdRaw =
      data.morOrderId ?? data.orderId ?? data.id ?? payload.orderId ?? payload.id;
    const externalIdRaw =
      data.orderMerchantExternalId ??
      data.merchantExternalId ??
      payload.orderMerchantExternalId;

    const morOrderId = typeof morOrderIdRaw === "string" ? morOrderIdRaw.trim() : "";
    const externalId = typeof externalIdRaw === "string" ? externalIdRaw.trim() : "";
    const decoded = decodeOrderMerchantExternalId(externalId);

    const metadata =
      data.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata)
        ? (data.metadata as Record<string, unknown>)
        : {};

    const userId =
      (typeof metadata.userId === "string" && metadata.userId.trim()) ||
      (typeof data.userId === "string" && data.userId.trim()) ||
      decoded?.userId ||
      "";
    const planCodeRaw = metadata.planCode ?? data.planCode ?? decoded?.planCode;
    const renderIdRaw =
      (typeof metadata.renderId === "string" && metadata.renderId.trim()) ||
      (typeof data.renderId === "string" && data.renderId.trim()) ||
      decoded?.renderId ||
      null;

    if (!morOrderId || !isValidUuid(userId) || !isValidPlanCode(planCodeRaw)) {
      return {
        status: 400,
        body: {
          code: "MISSING_ORDER_FIELDS",
          message: "Webhook payload is missing valid morOrderId, userId, or planCode.",
        },
      };
    }

    const plan = PLAN_CATALOG[planCodeRaw];
    const expiresAt = new Date(
      now.getTime() + PAID_ORDER_RETENTION_DAYS * 24 * 60 * 60 * 1000
    );

    const insertOrder = deps.insertOrderIdempotent ?? defaultInsertOrderIdempotent;
    const inserted = await insertOrder({
      userId,
      morOrderId,
      planCode: plan.planCode,
      amountCents: plan.amountCents,
      designsTotal: plan.designsTotal,
      expiresAt,
    });

    // 同一 Webhook 重放时 ON CONFLICT DO NOTHING 返回 null，直接幂等返回 200
    if (!inserted) {
      return {
        status: 200,
        body: {
          ok: true,
          duplicate: true,
          morOrderId,
        },
      };
    }

    let migratedRenderId: string | null = null;
    if (renderIdRaw && isValidUuid(renderIdRaw)) {
      const findRender = deps.findRenderForMigration ?? defaultFindRenderForMigration;
      const render = await findRender(renderIdRaw, userId);
      if (render) {
        const copyFn = deps.copyObjectWithVerify ?? copyObjectWithVerify;
        const newSourceKey = await migrateSingleR2Key(
          render.source_r2_key,
          userId,
          copyFn
        );
        const newPreviewKey = await migrateSingleR2Key(
          render.preview_r2_key,
          userId,
          copyFn
        );
        const newHdKey = await migrateSingleR2Key(render.hd_r2_key, userId, copyFn);

        const markPaid = deps.markRenderPaid ?? defaultMarkRenderPaid;
        await markPaid({
          renderId: render.id,
          userId,
          orderId: inserted.id,
          sourceR2Key: newSourceKey ?? render.source_r2_key,
          previewR2Key: newPreviewKey,
          hdR2Key: newHdKey,
          expiresAt,
        });
        migratedRenderId = render.id;
      }
    }

    const findEmail = deps.findUserEmail ?? defaultFindUserEmail;
    const emailFromPayload =
      typeof data.customerEmail === "string" && data.customerEmail.trim()
        ? data.customerEmail.trim()
        : null;
    const recipientEmail = (await findEmail(userId)) || emailFromPayload;

    if (recipientEmail) {
      const siteUrl = (
        deps.siteUrl ||
        process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
        "https://www.trueyard.app"
      ).replace(/\/+$/, "");
      const sendReceipt = deps.sendReceiptEmail ?? defaultSendReceiptEmail;
      await sendReceipt({
        to: recipientEmail,
        morOrderId,
        planName: plan.name,
        amountCents: plan.amountCents,
        designsTotal: plan.designsTotal,
        projectsUrl: `${siteUrl}/projects`,
      });
    }

    return {
      status: 200,
      body: {
        ok: true,
        duplicate: false,
        orderId: inserted.id,
        morOrderId,
        migratedRenderId,
      },
    };
  }

  if (REFUND_SUCCEEDED_EVENTS.has(eventType)) {
    const morOrderIdRaw =
      data.morOrderId ?? data.orderId ?? payload.orderId ?? data.originalOrderId;
    const morOrderId = typeof morOrderIdRaw === "string" ? morOrderIdRaw.trim() : "";
    if (!morOrderId) {
      return {
        status: 400,
        body: {
          code: "MISSING_ORDER_ID",
          message: "Refund webhook payload is missing morOrderId.",
        },
      };
    }

    const markRefunded =
      deps.markOrderRefundedIdempotent ?? defaultMarkOrderRefundedIdempotent;
    const updated = await markRefunded(morOrderId);

    return {
      status: 200,
      body: {
        ok: true,
        eventType,
        morOrderId,
        refunded: updated,
      },
    };
  }

  return {
    status: 200,
    body: {
      ok: true,
      ignored: true,
      eventType,
    },
  };
}

/** POST /api/webhooks/waffo：接收 Waffo Pancake 支付与退款回调。 */
export async function POST(req: Request): Promise<Response> {
  const rawBody = await req.text();
  const signatureHeader = req.headers.get("x-waffo-signature");

  try {
    const result = await handleWaffoWebhook(rawBody, signatureHeader);
    return Response.json(result.body, { status: result.status });
  } catch {
    return Response.json(
      {
        code: "WEBHOOK_PROCESSING_FAILED",
        message: "Failed to process Waffo webhook.",
      },
      { status: 500 }
    );
  }
}
