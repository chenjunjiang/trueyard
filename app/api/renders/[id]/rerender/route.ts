import { randomUUID } from "node:crypto";
import {
  getSql,
  isValidUuid,
  withTransaction,
  type OrderStatus,
  type RenderRow,
} from "../../../../../lib/db.ts";
import { enqueueRenderJobDefault, type SessionPayload } from "../../route.ts";

export const maxDuration = 300;

export interface RerenderTargetRow extends RenderRow {
  order_status?: OrderStatus | null;
}

export interface RerenderDeps {
  findRenderById: (renderId: string) => Promise<RerenderTargetRow | null>;
  claimFreeRerenderAtomic: (params: {
    originalRenderId: string;
    userId: string;
    newIdempotencyKey: string;
  }) => Promise<
    | { ok: true; newRenderId: string; usdaZone: string }
    | { ok: false; reason: "NOT_FOUND" | "UNLOCK_REQUIRED" | "ALREADY_USED" }
  >;
  enqueueRender: (renderId: string) => Promise<void>;
  rollbackRerenderOnQueueFailure: (originalRenderId: string, newRenderId: string) => Promise<void>;
}

export interface RerenderResult {
  status: number;
  body: Record<string, unknown>;
}

function createDefaultRerenderDeps(): RerenderDeps {
  return {
    async findRenderById(renderId) {
      const sql = getSql();
      const rows = await sql`
        SELECT r.*, o.status AS order_status
        FROM renders r
        LEFT JOIN orders o ON o.id = r.order_id
        WHERE r.id = ${renderId}
        LIMIT 1
      `;
      return rows.length ? (rows[0] as unknown as RerenderTargetRow) : null;
    },
    async claimFreeRerenderAtomic(params) {
      return withTransaction(async (client) => {
        const lock = await client.query<RenderRow>(
          `
          UPDATE renders
          SET free_rerender_used = TRUE,
              updated_at = NOW()
          WHERE id = $1
            AND user_id = $2
            AND order_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM orders o
              WHERE o.id = renders.order_id
                AND o.status = 'paid'
            )
            AND free_rerender_used = FALSE
            AND deleted_at IS NULL
          RETURNING *
          `,
          [params.originalRenderId, params.userId]
        );
        if (!lock.rows.length) {
          const check = await client.query<{
            order_id: string | null;
            order_status: OrderStatus | null;
            free_rerender_used: boolean;
            deleted_at: string | null;
          }>(
            `
            SELECT r.order_id, o.status AS order_status, r.free_rerender_used, r.deleted_at
            FROM renders r
            LEFT JOIN orders o ON o.id = r.order_id
            WHERE r.id = $1 AND r.user_id = $2
            `,
            [params.originalRenderId, params.userId]
          );
          if (!check.rows.length || check.rows[0].deleted_at !== null) {
            return { ok: false as const, reason: "NOT_FOUND" as const };
          }
          if (!check.rows[0].order_id || check.rows[0].order_status !== "paid") {
            return { ok: false as const, reason: "UNLOCK_REQUIRED" as const };
          }
          return { ok: false as const, reason: "ALREADY_USED" as const };
        }

        const original = lock.rows[0];
        const inserted = await client.query<{ id: string }>(
          `
          INSERT INTO renders (
            user_id, order_id, parent_render_id, credit_charged,
            idempotency_key, is_free_preview,
            zip_code, usda_zone, space_type, style_slug,
            low_maintenance, diy_budget, showcase_opt_in,
            source_r2_key, free_rerender_used, status, expires_at
          )
          VALUES (
            $1, $2, $3, FALSE,
            $4, FALSE,
            $5, $6, $7, $8,
            $9, $10, $11,
            $12, TRUE, 'queued', $13
          )
          RETURNING id
          `,
          [
            original.user_id,
            original.order_id,
            original.id,
            params.newIdempotencyKey,
            original.zip_code,
            original.usda_zone,
            original.space_type,
            original.style_slug,
            original.low_maintenance,
            original.diy_budget,
            original.showcase_opt_in,
            original.source_r2_key,
            original.expires_at,
          ]
        );

        return {
          ok: true as const,
          newRenderId: inserted.rows[0].id,
          usdaZone: original.usda_zone,
        };
      });
    },
    enqueueRender: enqueueRenderJobDefault,
    async rollbackRerenderOnQueueFailure(originalRenderId, newRenderId) {
      await withTransaction(async (client) => {
        await client.query(
          `
          UPDATE renders
          SET status = 'failed',
              error_code = 'QUEUE_PUBLISH_FAILED',
              updated_at = NOW()
          WHERE id = $1
          `,
          [newRenderId]
        );
        await client.query(
          `
          UPDATE renders
          SET free_rerender_used = FALSE,
              updated_at = NOW()
          WHERE id = $1
          `,
          [originalRenderId]
        );
      });
    },
  };
}

/**
 * 可测核心逻辑：付费图免费偏移重跑（限 1 次，原子置 free_rerender_used = true，不扣 orders.designs_remaining）。
 */
export async function handleRerender(
  renderId: string,
  session: SessionPayload | null,
  deps: RerenderDeps = createDefaultRerenderDeps()
): Promise<RerenderResult> {
  if (!session?.userId) {
    return {
      status: 401,
      body: {
        code: "UNAUTHORIZED",
        message: "Please sign in to rerender this design.",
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
        message: "You do not have permission to rerender this design.",
      },
    };
  }

  if (!original.order_id || original.order_status !== "paid") {
    return {
      status: 402,
      body: {
        code: "UNLOCK_REQUIRED",
        message: "Unlock your design first to use the free alignment rerender.",
      },
    };
  }

  if (original.free_rerender_used) {
    return {
      status: 409,
      body: {
        code: "RERENDER_ALREADY_USED",
        message: "The free rerender has already been used for this design.",
      },
    };
  }

  const claim = await deps.claimFreeRerenderAtomic({
    originalRenderId: renderId,
    userId: session.userId,
    newIdempotencyKey: `rerender:${renderId}:${randomUUID()}`,
  });

  if (!claim.ok) {
    if (claim.reason === "NOT_FOUND") {
      return {
        status: 404,
        body: { code: "RENDER_NOT_FOUND", message: "Design not found." },
      };
    }
    if (claim.reason === "UNLOCK_REQUIRED") {
      return {
        status: 402,
        body: {
          code: "UNLOCK_REQUIRED",
          message: "Unlock your design first to use the free alignment rerender.",
        },
      };
    }
    return {
      status: 409,
      body: {
        code: "RERENDER_ALREADY_USED",
        message: "The free rerender has already been used for this design.",
      },
    };
  }

  try {
    await deps.enqueueRender(claim.newRenderId);
  } catch {
    await deps.rollbackRerenderOnQueueFailure(renderId, claim.newRenderId);
    return {
      status: 503,
      body: {
        code: "QUEUE_UNAVAILABLE",
        message: "Queue temporarily unavailable. Your free rerender was restored — please retry.",
      },
    };
  }

  return {
    status: 202,
    body: {
      renderId: claim.newRenderId,
      status: "queued",
      usdaZone: claim.usdaZone,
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
  const result = await handleRerender(params.id, session);
  return Response.json(result.body, { status: result.status });
}
