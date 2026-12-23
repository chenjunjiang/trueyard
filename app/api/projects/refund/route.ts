import { Resend } from "resend";
import { getSessionFromRequest, type SessionPayload } from "../../../../lib/auth.ts";
import { getSql, isValidUuid, type OrderStatus, type PlanCode } from "../../../../lib/db.ts";
import {
  createWaffoRefund,
  type CreateWaffoRefundInput,
  type CreateWaffoRefundResult,
} from "../../../../lib/waffo.ts";

/** 14 天自动退款窗口（毫秒）。 */
export const REFUND_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

export interface RefundOrderRecord {
  id: string;
  user_id: string;
  mor_order_id: string;
  merchant_external_id?: string | null;
  plan_code: PlanCode;
  amount_cents: number;
  designs_total: number;
  designs_remaining: number;
  status: OrderStatus;
  created_at: string;
  has_bound_renders?: boolean;
}

export interface RefundDeps {
  freezeOrderForRefundAtomic?: (
    orderId: string,
    userId: string,
    now: Date
  ) => Promise<RefundOrderRecord | null>;
  findOrderByIdForUser?: (
    orderId: string,
    userId: string
  ) => Promise<RefundOrderRecord | null>;
  callWaffoRefund?: (input: CreateWaffoRefundInput) => Promise<CreateWaffoRefundResult>;
  markOrderRefunded?: (orderId: string) => Promise<void>;
  rollbackRefundFreeze?: (orderId: string, designsTotal: number) => Promise<void>;
  sendRefundReceiptEmail?: (input: {
    to: string;
    morOrderId: string;
    amountCents: number;
    refundId: string;
  }) => Promise<void>;
  now?: () => Date;
}

export interface RefundHandlerResult {
  status: number;
  body:
    | {
        ok: true;
        orderId: string;
        morOrderId: string;
        status: "refunded";
        amountCents: number;
        refundId: string;
      }
    | { code: string; message: string };
}

/**
 * 原子冻结符合 14 天 0 消耗且未解锁绑定任何生图条件的订单，防止并发双退或免费图解锁后零消耗秒退。
 */
async function defaultFreezeOrderForRefundAtomic(
  orderId: string,
  userId: string,
  now: Date
): Promise<RefundOrderRecord | null> {
  const sql = getSql();
  const cutoffIso = new Date(now.getTime() - REFUND_WINDOW_MS).toISOString();
  const rows = await sql`
    UPDATE orders
    SET status = 'refund_pending',
        designs_remaining = 0
    WHERE id = ${orderId}
      AND user_id = ${userId}
      AND status = 'paid'
      AND designs_remaining = designs_total
      AND created_at >= ${cutoffIso}::timestamptz
      AND NOT EXISTS (
        SELECT 1 FROM renders r WHERE r.order_id = orders.id
      )
    RETURNING id, user_id, mor_order_id, merchant_external_id, plan_code, amount_cents, designs_total, designs_remaining, status, created_at
  `;
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: String(r.id),
    user_id: String(r.user_id),
    mor_order_id: String(r.mor_order_id),
    merchant_external_id: r.merchant_external_id ? String(r.merchant_external_id) : null,
    plan_code: r.plan_code as PlanCode,
    amount_cents: Number(r.amount_cents),
    designs_total: Number(r.designs_total),
    designs_remaining: Number(r.designs_remaining),
    status: r.status as OrderStatus,
    created_at: new Date(r.created_at as string).toISOString(),
  };
}

/** 查询订单当前状态，用于在原子冻结未命中时返回精准拒绝原因。 */
async function defaultFindOrderByIdForUser(
  orderId: string,
  userId: string
): Promise<RefundOrderRecord | null> {
  const sql = getSql();
  const rows = await sql`
    SELECT
      o.id,
      o.user_id,
      o.mor_order_id,
      o.merchant_external_id,
      o.plan_code,
      o.amount_cents,
      o.designs_total,
      o.designs_remaining,
      o.status,
      o.created_at,
      EXISTS (SELECT 1 FROM renders r WHERE r.order_id = o.id) AS has_bound_renders
    FROM orders o
    WHERE o.id = ${orderId}
      AND o.user_id = ${userId}
    LIMIT 1
  `;
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: String(r.id),
    user_id: String(r.user_id),
    mor_order_id: String(r.mor_order_id),
    merchant_external_id: r.merchant_external_id ? String(r.merchant_external_id) : null,
    plan_code: r.plan_code as PlanCode,
    amount_cents: Number(r.amount_cents),
    designs_total: Number(r.designs_total),
    designs_remaining: Number(r.designs_remaining),
    status: r.status as OrderStatus,
    created_at: new Date(r.created_at as string).toISOString(),
    has_bound_renders: Boolean(r.has_bound_renders),
  };
}

/** 上游 Waffo 退款成功后将订单最终状态置为 refunded。 */
async function defaultMarkOrderRefunded(orderId: string): Promise<void> {
  const sql = getSql();
  await sql`
    UPDATE orders
    SET status = 'refunded'
    WHERE id = ${orderId}
      AND status = 'refund_pending'
  `;
}

/** 上游 Waffo 退款失败时回滚冻结状态并恢复全部可用额度。 */
async function defaultRollbackRefundFreeze(
  orderId: string,
  designsTotal: number
): Promise<void> {
  const sql = getSql();
  await sql`
    UPDATE orders
    SET status = 'paid',
        designs_remaining = ${designsTotal}
    WHERE id = ${orderId}
      AND status = 'refund_pending'
  `;
}

/** 通过 Resend 发送退款凭证邮件。 */
async function defaultSendRefundReceiptEmail(input: {
  to: string;
  morOrderId: string;
  amountCents: number;
  refundId: string;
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
    subject: `Your TrueYard Refund Confirmation (${input.morOrderId})`,
    text: [
      `Your TrueYard refund has been processed.`,
      `Order ID: ${input.morOrderId}`,
      `Refund Reference: ${input.refundId}`,
      `Refund Amount: ${amountFormatted} USD`,
      `Funds typically appear back on your original payment method within 3-5 business days.`,
    ].join("\n"),
    html: `<p>Your TrueYard refund has been processed.</p>
<p><strong>Order ID:</strong> ${input.morOrderId}<br/>
<strong>Refund Reference:</strong> ${input.refundId}<br/>
<strong>Refund Amount:</strong> ${amountFormatted} USD</p>
<p>Funds typically appear back on your original payment method within 3–5 business days.</p>`,
  });

  if (error) {
    throw new Error(`Resend refund email failed: ${error.message}`);
  }
}

/**
 * 处理 14 天 0 消耗自动秒退的核心逻辑（可独立单测）。
 * 流程：校验 Session/orderId -> 原子冻结 refund_pending + designs_remaining=0 -> 调 Waffo Refund -> 置 refunded + 发邮件（失败则回滚 paid + 恢复额度返回 502）。
 */
export async function handleRefundRequest(
  body: unknown,
  session: SessionPayload | null,
  deps: RefundDeps = {}
): Promise<RefundHandlerResult> {
  if (!session) {
    return {
      status: 401,
      body: {
        code: "UNAUTHORIZED",
        message: "Please sign in to request a refund.",
      },
    };
  }

  if (!body || typeof body !== "object") {
    return {
      status: 400,
      body: {
        code: "INVALID_REQUEST",
        message: "Please provide a valid orderId.",
      },
    };
  }

  const { orderId, reason } = body as {
    orderId?: unknown;
    reason?: unknown;
  };

  if (typeof orderId !== "string" || !isValidUuid(orderId)) {
    return {
      status: 400,
      body: {
        code: "INVALID_ORDER_ID",
        message: "Invalid orderId format.",
      },
    };
  }

  const now = (deps.now ?? (() => new Date()))();
  const freezeOrder = deps.freezeOrderForRefundAtomic ?? defaultFreezeOrderForRefundAtomic;
  const frozen = await freezeOrder(orderId, session.userId, now);

  if (!frozen) {
    const findOrder = deps.findOrderByIdForUser ?? defaultFindOrderByIdForUser;
    const existing = await findOrder(orderId, session.userId);
    if (!existing) {
      return {
        status: 404,
        body: {
          code: "ORDER_NOT_FOUND",
          message: "Order not found.",
        },
      };
    }

    if (existing.status === "refunded" || existing.status === "refund_pending") {
      return {
        status: 409,
        body: {
          code: "ALREADY_REFUNDED",
          message: "This order has already been refunded or is currently processing.",
        },
      };
    }

    if (existing.status !== "paid") {
      return {
        status: 409,
        body: {
          code: "REFUND_NOT_ELIGIBLE",
          message: "This order is not eligible for a refund.",
        },
      };
    }

    if (existing.designs_remaining < existing.designs_total || existing.has_bound_renders) {
      return {
        status: 409,
        body: {
          code: "CREDITS_ALREADY_USED",
          message: "Refunds are only available for unused packs with 0 designs used.",
        },
      };
    }

    const createdMs = new Date(existing.created_at).getTime();
    if (!Number.isFinite(createdMs) || now.getTime() - createdMs > REFUND_WINDOW_MS) {
      return {
        status: 409,
        body: {
          code: "REFUND_WINDOW_EXPIRED",
          message: "The 14-day self-service refund window for this order has expired.",
        },
      };
    }

    return {
      status: 409,
      body: {
        code: "REFUND_NOT_ELIGIBLE",
        message: "This order is not eligible for a refund.",
      },
    };
  }

  const refundReason =
    typeof reason === "string" && reason.trim()
      ? reason.trim().slice(0, 200)
      : "customer_14d_unused_self_service";

  const callWaffoRefund = deps.callWaffoRefund ?? createWaffoRefund;
  let refundRes: CreateWaffoRefundResult;
  try {
    refundRes = await callWaffoRefund({
      orderMerchantExternalId: frozen.merchant_external_id || frozen.mor_order_id,
      morOrderId: frozen.mor_order_id,
      reason: refundReason,
    });
  } catch {
    const rollback = deps.rollbackRefundFreeze ?? defaultRollbackRefundFreeze;
    await rollback(frozen.id, frozen.designs_total);
    return {
      status: 502,
      body: {
        code: "REFUND_PROVIDER_ERROR",
        message:
          "Unable to process refund with our payment provider right now. Your remaining designs have been restored.",
      },
    };
  }

  const markRefunded = deps.markOrderRefunded ?? defaultMarkOrderRefunded;
  await markRefunded(frozen.id);

  const sendRefundEmail = deps.sendRefundReceiptEmail ?? defaultSendRefundReceiptEmail;
  try {
    await sendRefundEmail({
      to: session.email,
      morOrderId: frozen.mor_order_id,
      amountCents: frozen.amount_cents,
      refundId: refundRes.refundId,
    });
  } catch {
    // 退款凭证邮件失败绝不阻断已完成的退款 200 响应
  }

  return {
    status: 200,
    body: {
      ok: true,
      orderId: frozen.id,
      morOrderId: frozen.mor_order_id,
      status: "refunded",
      amountCents: frozen.amount_cents,
      refundId: refundRes.refundId,
    },
  };
}

/** POST /api/projects/refund：14 天 0 消耗自动秒退。 */
export async function POST(req: Request): Promise<Response> {
  const session = getSessionFromRequest(req);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json(
      { code: "INVALID_JSON", message: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  try {
    const result = await handleRefundRequest(body, session);
    return Response.json(result.body, { status: result.status });
  } catch {
    return Response.json(
      {
        code: "REFUND_FAILED",
        message: "Unable to process your refund right now. Please try again.",
      },
      { status: 500 }
    );
  }
}
