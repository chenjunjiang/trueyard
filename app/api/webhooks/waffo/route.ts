import { Resend } from "resend";
import { getSql, isValidUuid, withTransaction, type PlanCode } from "../../../../lib/db.ts";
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
  order_id?: string | null;
  source_r2_key: string;
  preview_r2_key: string | null;
  hd_r2_key: string | null;
}

export type RefundWebhookUpdateResult = boolean | "updated" | "already_refunded" | "not_found";

export interface WaffoWebhookDeps {
  verifySignature?: (
    rawBody: string,
    signatureHeader: string | null | undefined,
    nowMs?: number
  ) => Promise<boolean>;
  insertOrderIdempotent?: (input: {
    userId: string;
    morOrderId: string;
    merchantExternalId?: string | null;
    planCode: PlanCode;
    amountCents: number;
    designsTotal: number;
    expiresAt: Date;
  }) => Promise<InsertedOrderRecord | null>;
  findOrderByMorId?: (morOrderId: string) => Promise<InsertedOrderRecord | null>;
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
  markOrderRefundedIdempotent?: (morOrderId: string) => Promise<RefundWebhookUpdateResult>;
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

/** 默认幂等入账实现：按 mor_order_id 唯一约束执行 ON CONFLICT DO NOTHING，同时持久化 merchant_external_id。 */
async function defaultInsertOrderIdempotent(input: {
  userId: string;
  morOrderId: string;
  merchantExternalId?: string | null;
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
      merchant_external_id,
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
      ${input.merchantExternalId ?? null},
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

/** 按 mor_order_id 回查已有订单，供 Webhook 重放时幂等续跑未完成的 R2 迁移。 */
async function defaultFindOrderByMorId(morOrderId: string): Promise<InsertedOrderRecord | null> {
  const sql = getSql();
  const rows = await sql`
    SELECT id, user_id, mor_order_id, plan_code, amount_cents, designs_total, expires_at
    FROM orders
    WHERE mor_order_id = ${morOrderId}
    LIMIT 1
  `;
  if (!rows.length) return null;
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
    SELECT id, user_id, order_id, source_r2_key, preview_r2_key, hd_r2_key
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
    order_id: r.order_id ? String(r.order_id) : null,
    source_r2_key: String(r.source_r2_key),
    preview_r2_key: r.preview_r2_key ? String(r.preview_r2_key) : null,
    hd_r2_key: r.hd_r2_key ? String(r.hd_r2_key) : null,
  };
}

/**
 * 幂等绑定并解锁免费图为付费态（仅当 order_id IS NULL 时更新），
 * 同步扣减该订单 1 次 designs_remaining，杜绝“免费图解锁 0 消耗后秒退”套利。
 */
async function defaultMarkRenderPaid(input: {
  renderId: string;
  userId: string;
  orderId: string;
  sourceR2Key: string;
  previewR2Key: string | null;
  hdR2Key: string | null;
  expiresAt: Date;
}): Promise<void> {
  await withTransaction(async (client) => {
    const updated = await client.query<{ id: string }>(
      `
      UPDATE renders
      SET order_id = $3,
          is_free_preview = FALSE,
          source_r2_key = $4,
          preview_r2_key = $5,
          hd_r2_key = $6,
          expires_at = $7::timestamptz,
          updated_at = NOW()
      WHERE id = $1
        AND user_id = $2
        AND order_id IS NULL
      RETURNING id
      `,
      [
        input.renderId,
        input.userId,
        input.orderId,
        input.sourceR2Key,
        input.previewR2Key,
        input.hdR2Key,
        input.expiresAt.toISOString(),
      ]
    );
    if (updated.rows.length > 0) {
      await client.query(
        `
        UPDATE orders
        SET designs_remaining = GREATEST(0, designs_remaining - 1)
        WHERE id = $1
          AND status = 'paid'
        `,
        [input.orderId]
      );
    }
  });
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

  const from = process.env.RESEND_FROM_EMAIL?.trim() || "TrueYard <noreply@trueyardai.com>";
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

/** 幂等标记订单为已退款并清零剩余额度；若订单尚未入账则返回 not_found 以触发上游退避重试。 */
async function defaultMarkOrderRefundedIdempotent(
  morOrderId: string
): Promise<"updated" | "already_refunded" | "not_found"> {
  const sql = getSql();
  const updated = await sql`
    UPDATE orders
    SET status = 'refunded',
        designs_remaining = 0
    WHERE mor_order_id = ${morOrderId}
      AND status <> 'refunded'
    RETURNING id
  `;
  if (updated.length > 0) {
    return "updated";
  }
  const existing = await sql`
    SELECT status FROM orders
    WHERE mor_order_id = ${morOrderId}
    LIMIT 1
  `;
  if (!existing.length) {
    return "not_found";
  }
  return "already_refunded";
}

/** 解析支付回调中的实付金额（兼容 amountCents 整数美分与 amount 美元小数/美分整数）。 */
function parsePaidAmountCents(
  data: Record<string, unknown>,
  payload: Record<string, unknown>
): number | null {
  const rawCents = data.amountCents ?? payload.amountCents;
  if (rawCents !== undefined && rawCents !== null && rawCents !== "") {
    const parsed = Number(rawCents);
    return Number.isFinite(parsed) ? Math.round(parsed) : Number.NaN;
  }
  const rawAmount = data.amount ?? payload.amount;
  if (rawAmount !== undefined && rawAmount !== null && rawAmount !== "") {
    const parsed = Number(rawAmount);
    if (!Number.isFinite(parsed)) return Number.NaN;
    if (
      (typeof rawAmount === "string" && rawAmount.includes(".")) ||
      (typeof rawAmount === "number" && !Number.isInteger(rawAmount))
    ) {
      return Math.round(parsed * 100);
    }
    return Math.round(parsed);
  }
  return null;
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

    const metaUserId =
      (typeof metadata.userId === "string" && metadata.userId.trim()) ||
      (typeof data.userId === "string" && data.userId.trim()) ||
      "";
    const metaPlanCode =
      typeof metadata.planCode === "string" && metadata.planCode.trim()
        ? metadata.planCode.trim()
        : typeof data.planCode === "string" && data.planCode.trim()
          ? data.planCode.trim()
          : "";
    const metaRenderId =
      (typeof metadata.renderId === "string" && metadata.renderId.trim()) ||
      (typeof data.renderId === "string" && data.renderId.trim()) ||
      null;

    // 服务端签发编码的 orderMerchantExternalId（decoded）为最高权威源；
    // 若 payload/metadata 携带 userId 或 planCode 且与 decoded 冲突，立即拒绝入账防套利篡改
    if (decoded) {
      if (metaUserId && metaUserId !== decoded.userId) {
        return {
          status: 400,
          body: {
            code: "ORDER_METADATA_MISMATCH",
            message: "Webhook userId conflicts with server-issued orderMerchantExternalId.",
          },
        };
      }
      if (metaPlanCode && metaPlanCode !== decoded.planCode) {
        return {
          status: 400,
          body: {
            code: "ORDER_METADATA_MISMATCH",
            message: "Webhook planCode conflicts with server-issued orderMerchantExternalId.",
          },
        };
      }
    }

    const userId = decoded?.userId || metaUserId;
    const planCodeRaw = decoded?.planCode ?? (metaPlanCode || undefined);
    const renderIdRaw = decoded?.renderId ?? metaRenderId;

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

    // 校验支付币种（若回调携带 currency 则必须为 USD）
    const rawCurrency = data.currency ?? payload.currency;
    if (rawCurrency !== undefined && rawCurrency !== null && rawCurrency !== "") {
      if (typeof rawCurrency !== "string" || rawCurrency.trim().toUpperCase() !== "USD") {
        return {
          status: 400,
          body: {
            code: "INVALID_CURRENCY",
            message: "Webhook payment currency must be USD.",
          },
        };
      }
    }

    // 校验实付金额（若回调携带 amount / amountCents 则不得低于套餐定价）
    const paidAmountCents = parsePaidAmountCents(data, payload);
    if (
      paidAmountCents !== null &&
      (!Number.isFinite(paidAmountCents) || paidAmountCents < plan.amountCents)
    ) {
      return {
        status: 400,
        body: {
          code: "AMOUNT_MISMATCH",
          message: "Webhook payment amount is below the expected pack price.",
        },
      };
    }

    const expiresAt = new Date(
      now.getTime() + PAID_ORDER_RETENTION_DAYS * 24 * 60 * 60 * 1000
    );

    const insertOrder = deps.insertOrderIdempotent ?? defaultInsertOrderIdempotent;
    const inserted = await insertOrder({
      userId,
      morOrderId,
      merchantExternalId: externalId || null,
      planCode: plan.planCode,
      amountCents: plan.amountCents,
      designsTotal: plan.designsTotal,
      expiresAt,
    });

    const isDuplicate = !inserted;
    let activeOrder: InsertedOrderRecord | null = inserted;
    if (!activeOrder) {
      const findOrder =
        deps.findOrderByMorId ??
        (deps.insertOrderIdempotent ? undefined : defaultFindOrderByMorId);
      activeOrder = findOrder ? await findOrder(morOrderId) : null;
      if (!activeOrder) {
        return {
          status: 200,
          body: {
            ok: true,
            duplicate: true,
            morOrderId,
          },
        };
      }
    }

    const orderExpiresAt = new Date(activeOrder.expiresAt);
    let migratedRenderId: string | null = null;
    if (renderIdRaw && isValidUuid(renderIdRaw)) {
      const findRender = deps.findRenderForMigration ?? defaultFindRenderForMigration;
      const render = await findRender(renderIdRaw, userId);
      // 仅当该图尚未绑定 order_id 时执行 R2 迁移与绑定（支持订单已落库但上次迁移中途失败时的幂等续跑）
      if (render && !render.order_id) {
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
          orderId: activeOrder.id,
          sourceR2Key: newSourceKey ?? render.source_r2_key,
          previewR2Key: newPreviewKey,
          hdR2Key: newHdKey,
          expiresAt: orderExpiresAt,
        });
        migratedRenderId = render.id;
      }
    }

    if (isDuplicate) {
      return {
        status: 200,
        body: {
          ok: true,
          duplicate: true,
          orderId: activeOrder.id,
          morOrderId,
          migratedRenderId,
        },
      };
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
        "https://trueyardai.com"
      ).replace(/\/+$/, "");
      const sendReceipt = deps.sendReceiptEmail ?? defaultSendReceiptEmail;
      try {
        await sendReceipt({
          to: recipientEmail,
          morOrderId,
          planName: plan.name,
          amountCents: plan.amountCents,
          designsTotal: plan.designsTotal,
          projectsUrl: `${siteUrl}/projects`,
        });
      } catch {
        // 收据邮件瞬时失败绝不阻断 Webhook 200 应答，避免上游无效重放
      }
    }

    return {
      status: 200,
      body: {
        ok: true,
        duplicate: false,
        orderId: activeOrder.id,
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
    const refundOutcome = await markRefunded(morOrderId);

    if (refundOutcome === "not_found") {
      return {
        status: 500,
        body: {
          code: "ORDER_NOT_FOUND_RETRY",
          message: "Order not yet recorded; retry later.",
        },
      };
    }

    return {
      status: 200,
      body: {
        ok: true,
        eventType,
        morOrderId,
        refunded: refundOutcome === true || refundOutcome === "updated",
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
