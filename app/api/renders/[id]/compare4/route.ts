import { randomUUID } from "node:crypto";
import {
  getSql,
  isValidUuid,
  markRenderFailedAndRefundCredit,
  withTransaction,
  type OrderRow,
  type RenderRow,
} from "../../../../../lib/db.ts";
import { copyObjectWithVerify } from "../../../../../lib/r2.ts";
import { enqueueRenderJobDefault, type SessionPayload } from "../../route.ts";

export const maxDuration = 300;

const DEFAULT_COMPARE4_STYLES = [
  "native-cottage",
  "modern",
  "mediterranean-drought",
  "family-lawn-patio",
  "japanese-zen",
  "english-garden",
];

export interface Compare4Body {
  styles?: string[];
}

export interface Compare4SubTask {
  renderId: string;
  styleSlug: string;
  status: "queued" | "failed";
}

export interface Compare4Deps {
  findRenderById: (renderId: string) => Promise<RenderRow | null>;
  findCompleteOrderForUser: (
    userId: string,
    preferredOrderId: string | null
  ) => Promise<OrderRow | null>;
  copyObjectWithVerify?: (
    sourceKey: string,
    destinationKey: string
  ) => Promise<{ verified: boolean; contentLength: number }>;
  createCompare4TasksAtomic: (params: {
    original: RenderRow;
    orderId: string;
    styles: [string, string, string, string];
    idempotencyKeys: [string, string, string, string];
  }) => Promise<
    | { ok: true; designsRemaining: number; items: Array<{ renderId: string; styleSlug: string }> }
    | { ok: false; reason: "INSUFFICIENT_CREDITS" }
  >;
  enqueueRender: (renderId: string) => Promise<void>;
  refundSingleTask: (renderId: string, errorCode: string) => Promise<boolean>;
}

export interface Compare4Result {
  status: number;
  body: Record<string, unknown>;
}

/** 归一化 4 种不同风格列表：去重并按需从默认风格补齐至恰好 4 种。 */
function resolveFourStyles(requested?: string[], excludeOriginal?: string): [string, string, string, string] {
  const picked: string[] = [];
  const seen = new Set<string>();

  for (const raw of requested ?? []) {
    const slug = raw.trim().toLowerCase();
    if (slug && slug.length <= 64 && !seen.has(slug)) {
      seen.add(slug);
      picked.push(slug);
      if (picked.length === 4) break;
    }
  }

  for (const fallback of DEFAULT_COMPARE4_STYLES) {
    if (picked.length === 4) break;
    if (!seen.has(fallback) && fallback !== excludeOriginal) {
      seen.add(fallback);
      picked.push(fallback);
    }
  }
  for (const fallback of DEFAULT_COMPARE4_STYLES) {
    if (picked.length === 4) break;
    if (!seen.has(fallback)) {
      seen.add(fallback);
      picked.push(fallback);
    }
  }

  return [picked[0], picked[1], picked[2], picked[3]];
}

function createDefaultCompare4Deps(): Compare4Deps {
  return {
    async findRenderById(renderId) {
      const sql = getSql();
      const rows = await sql`
        SELECT * FROM renders
        WHERE id = ${renderId}
        LIMIT 1
      `;
      return rows.length ? (rows[0] as unknown as RenderRow) : null;
    },
    async findCompleteOrderForUser(userId, preferredOrderId) {
      const sql = getSql();
      if (preferredOrderId && isValidUuid(preferredOrderId)) {
        const rows = await sql`
          SELECT * FROM orders
          WHERE id = ${preferredOrderId}
            AND user_id = ${userId}
            AND plan_code = 'complete_1999'
            AND status = 'paid'
            AND expires_at > NOW()
          LIMIT 1
        `;
        if (rows.length) return rows[0] as unknown as OrderRow;
      }
      const rows = await sql`
        SELECT * FROM orders
        WHERE user_id = ${userId}
          AND plan_code = 'complete_1999'
          AND status = 'paid'
          AND expires_at > NOW()
        ORDER BY designs_remaining DESC, expires_at ASC
        LIMIT 1
      `;
      return rows.length ? (rows[0] as unknown as OrderRow) : null;
    },
    copyObjectWithVerify,
    async createCompare4TasksAtomic(params) {
      return withTransaction(async (client) => {
        // 原子一次性扣减 4 次，绝不出现不足 4 次却扣费的情况
        const deduct = await client.query<{ designs_remaining: number; expires_at: string }>(
          `
          UPDATE orders
          SET designs_remaining = designs_remaining - 4
          WHERE id = $1
            AND user_id = $2
            AND plan_code = 'complete_1999'
            AND status = 'paid'
            AND expires_at > NOW()
            AND designs_remaining >= 4
          RETURNING designs_remaining, expires_at
          `,
          [params.orderId, params.original.user_id]
        );
        if (!deduct.rows.length) {
          return { ok: false as const, reason: "INSUFFICIENT_CREDITS" as const };
        }

        const expiresAt = deduct.rows[0].expires_at;
        const items: Array<{ renderId: string; styleSlug: string }> = [];

        // 拆成 4 条独立 renders 子任务，单张失败时只退还 1 次
        for (let i = 0; i < 4; i++) {
          const styleSlug = params.styles[i];
          const idempotencyKey = params.idempotencyKeys[i];
          const inserted = await client.query<{ id: string }>(
            `
            INSERT INTO renders (
              user_id, order_id, idempotency_key, is_free_preview,
              zip_code, usda_zone, space_type, style_slug,
              low_maintenance, diy_budget, showcase_opt_in,
              source_r2_key, status, expires_at
            )
            VALUES (
              $1, $2, $3, FALSE,
              $4, $5, $6, $7,
              $8, $9, $10,
              $11, 'queued', $12
            )
            RETURNING id
            `,
            [
              params.original.user_id,
              params.orderId,
              idempotencyKey,
              params.original.zip_code,
              params.original.usda_zone,
              params.original.space_type,
              styleSlug,
              params.original.low_maintenance,
              params.original.diy_budget,
              params.original.showcase_opt_in,
              params.original.source_r2_key,
              expiresAt,
            ]
          );
          items.push({
            renderId: inserted.rows[0].id,
            styleSlug,
          });
        }

        return {
          ok: true as const,
          designsRemaining: Number(deduct.rows[0].designs_remaining),
          items,
        };
      });
    },
    enqueueRender: enqueueRenderJobDefault,
    refundSingleTask: markRenderFailedAndRefundCredit,
  };
}

/**
 * 可测核心逻辑：4 风格对比板。
 * 仅 complete_1999 订单且 designs_remaining >= 4 可调，原子扣 4 次并拆为 4 条独立子任务并发入队 QStash。
 */
export async function handleCompare4(
  renderId: string,
  body: Compare4Body,
  session: SessionPayload | null,
  deps: Compare4Deps = createDefaultCompare4Deps()
): Promise<Compare4Result> {
  if (!session?.userId) {
    return {
      status: 401,
      body: {
        code: "UNAUTHORIZED",
        message: "Please sign in to run a 4-style comparison.",
      },
    };
  }

  if (!isValidUuid(renderId)) {
    return {
      status: 404,
      body: {
        code: "RENDER_NOT_FOUND",
        message: "Design not found.",
      },
    };
  }

  const original = await deps.findRenderById(renderId);
  if (!original || original.deleted_at !== null) {
    return {
      status: 404,
      body: {
        code: "RENDER_NOT_FOUND",
        message: "Design not found.",
      },
    };
  }

  if (original.user_id !== session.userId) {
    return {
      status: 403,
      body: {
        code: "FORBIDDEN",
        message: "You do not have permission to use this design.",
      },
    };
  }

  const order = await deps.findCompleteOrderForUser(session.userId, original.order_id);
  if (!order || order.plan_code !== "complete_1999") {
    return {
      status: 403,
      body: {
        code: "COMPLETE_PLAN_REQUIRED",
        message: "4-style comparison boards require the Complete Yard Pack.",
      },
    };
  }

  if (order.designs_remaining < 4) {
    return {
      status: 402,
      body: {
        code: "INSUFFICIENT_CREDITS",
        message: "You need at least 4 remaining designs to run a 4-style comparison.",
      },
    };
  }

  // 若原图的源图仍位于 free/ 前缀，先迁移到受 180 天保护的 paid/ 前缀再派生 4 条子任务
  let effectiveOriginal = original;
  if (original.source_r2_key.startsWith("free/")) {
    const paidSourceKey = `paid/${original.user_id}/${original.id}_src.jpg`;
    const copyFn = deps.copyObjectWithVerify ?? copyObjectWithVerify;
    const copyRes = await copyFn(original.source_r2_key, paidSourceKey);
    if (!copyRes.verified) {
      return {
        status: 500,
        body: {
          code: "SOURCE_MIGRATION_FAILED",
          message: "Unable to prepare your yard photo for 4-style comparison. Please try again.",
        },
      };
    }
    effectiveOriginal = {
      ...original,
      source_r2_key: paidSourceKey,
    };
  }

  const styles = resolveFourStyles(body.styles, original.style_slug);
  const batchId = randomUUID();
  const idempotencyKeys: [string, string, string, string] = [
    `compare4:${renderId}:${batchId}:0`,
    `compare4:${renderId}:${batchId}:1`,
    `compare4:${renderId}:${batchId}:2`,
    `compare4:${renderId}:${batchId}:3`,
  ];

  const created = await deps.createCompare4TasksAtomic({
    original: effectiveOriginal,
    orderId: order.id,
    styles,
    idempotencyKeys,
  });

  if (!created.ok) {
    return {
      status: 402,
      body: {
        code: "INSUFFICIENT_CREDITS",
        message: "You need at least 4 remaining designs to run a 4-style comparison.",
      },
    };
  }

  // 并发入队 4 条独立 QStash 任务；若某条入队失败，仅对该单条子任务退还 1 次额度
  const enqueueResults = await Promise.allSettled(
    created.items.map((item) => deps.enqueueRender(item.renderId))
  );

  let refundedCount = 0;
  const items: Compare4SubTask[] = [];
  for (let i = 0; i < created.items.length; i++) {
    const item = created.items[i];
    const settled = enqueueResults[i];
    if (settled.status === "fulfilled") {
      items.push({
        renderId: item.renderId,
        styleSlug: item.styleSlug,
        status: "queued",
      });
    } else {
      const refunded = await deps.refundSingleTask(item.renderId, "QUEUE_PUBLISH_FAILED");
      if (refunded) refundedCount++;
      items.push({
        renderId: item.renderId,
        styleSlug: item.styleSlug,
        status: "failed",
      });
    }
  }

  return {
    status: 202,
    body: {
      parentRenderId: renderId,
      renderIds: items.map((item) => item.renderId),
      designsRemaining: created.designsRemaining + refundedCount,
      items,
    },
  };
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  const [authMod, params] = await Promise.all([
    import("@/lib/auth"),
    context.params,
  ]);
  const session = authMod.getSessionFromRequest(req);
  let body: Compare4Body = {};
  try {
    body = (await req.json()) as Compare4Body;
  } catch {
    body = {};
  }

  const result = await handleCompare4(params.id, body, session);
  return Response.json(result.body, { status: result.status });
}
