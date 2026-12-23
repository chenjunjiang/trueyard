import { timingSafeEqual } from "node:crypto";
import { getSql, markRenderFailedAndRefundCredit } from "../../../../lib/db.ts";
import { deleteObjectKeys } from "../../../../lib/r2.ts";

export interface ExpiredFreeRenderRecord {
  id: string;
  order_id: string | null;
  source_r2_key: string;
  preview_r2_key: string | null;
  hd_r2_key: string | null;
  pdf_r2_key: string | null;
}

export interface ReconcileDeps {
  findStaleRenders: () => Promise<Array<{ id: string }>>;
  markRenderFailedAndRefundCredit: (renderId: string, errorCode: string) => Promise<boolean>;
  findExpiredUnpaidRenders: () => Promise<ExpiredFreeRenderRecord[]>;
  deleteR2Objects: (keys: string[]) => Promise<number>;
  markRendersDeleted: (renderIds: string[]) => Promise<number>;
}

export interface ReconcileSummary {
  ok: true;
  staleFound: number;
  staleRefunded: number;
  expiredRendersCleaned: number;
  r2ObjectsDeleted: number;
}

/** 校验 CRON_SECRET（支持 Authorization: Bearer <secret> 或 x-cron-secret 头，恒定时间比对）。 */
export function verifyCronSecret(req: Request, expectedSecret = process.env.CRON_SECRET): boolean {
  const secret = (expectedSecret ?? "").trim();
  if (!secret) return false;

  const authHeader = req.headers.get("authorization") || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const headerToken = (req.headers.get("x-cron-secret") || "").trim();
  const provided = bearerToken || headerToken;
  if (!provided) return false;

  const a = Buffer.from(secret);
  const b = Buffer.from(provided);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function createDefaultReconcileDeps(): ReconcileDeps {
  return {
    async findStaleRenders() {
      const sql = getSql();
      const rows = await sql`
        SELECT id
        FROM renders
        WHERE status IN ('queued', 'processing')
          AND updated_at < NOW() - INTERVAL '5 minutes'
          AND deleted_at IS NULL
        ORDER BY updated_at ASC
        LIMIT 100
      `;
      return rows.map((row) => ({ id: String(row.id) }));
    },
    markRenderFailedAndRefundCredit,
    async findExpiredUnpaidRenders() {
      const sql = getSql();
      // DB 驱动安全删图唯一事实源：严格要求 order_id IS NULL AND deleted_at IS NULL AND expires_at < NOW()
      const rows = await sql`
        SELECT id, order_id, source_r2_key, preview_r2_key, hd_r2_key, pdf_r2_key
        FROM renders
        WHERE order_id IS NULL
          AND deleted_at IS NULL
          AND expires_at IS NOT NULL
          AND expires_at < NOW()
        ORDER BY expires_at ASC
        LIMIT 200
      `;
      return rows.map((row) => ({
        id: String(row.id),
        order_id: row.order_id ? String(row.order_id) : null,
        source_r2_key: String(row.source_r2_key),
        preview_r2_key: row.preview_r2_key ? String(row.preview_r2_key) : null,
        hd_r2_key: row.hd_r2_key ? String(row.hd_r2_key) : null,
        pdf_r2_key: row.pdf_r2_key ? String(row.pdf_r2_key) : null,
      }));
    },
    deleteR2Objects: deleteObjectKeys,
    async markRendersDeleted(renderIds) {
      if (!renderIds.length) return 0;
      const sql = getSql();
      const rows = await sql`
        UPDATE renders
        SET deleted_at = NOW(),
            updated_at = NOW()
        WHERE id = ANY(${renderIds}::uuid[])
          AND order_id IS NULL
          AND deleted_at IS NULL
        RETURNING id
      `;
      return rows.length;
    },
  };
}

/**
 * 可测核心巡检逻辑：
 * 1) 扫 5 分钟以上僵死任务（queued/processing）自动置 failed 并退还额度；
 * 2) DB 驱动安全删图：严格确认 order_id IS NULL 且已过期后删除 R2 对象并置 deleted_at = NOW()。
 */
export async function handleReconcile(
  deps: ReconcileDeps = createDefaultReconcileDeps()
): Promise<ReconcileSummary> {
  // 1. 僵死任务对账与退额
  const staleRows = await deps.findStaleRenders();
  let staleRefunded = 0;
  for (const row of staleRows) {
    const refunded = await deps.markRenderFailedAndRefundCredit(row.id, "WORKER_TIMEOUT");
    if (refunded) staleRefunded++;
  }

  // 2. DB 驱动安全清理无订单过期图（纵深防御：内存再过滤一次 order_id === null）
  const expiredCandidates = await deps.findExpiredUnpaidRenders();
  const safeExpired = expiredCandidates.filter((item) => item.order_id === null);

  let r2ObjectsDeleted = 0;
  let expiredRendersCleaned = 0;

  if (safeExpired.length > 0) {
    const keysToDelete: string[] = [];
    for (const row of safeExpired) {
      if (row.source_r2_key) keysToDelete.push(row.source_r2_key);
      if (row.preview_r2_key) keysToDelete.push(row.preview_r2_key);
      if (row.hd_r2_key) keysToDelete.push(row.hd_r2_key);
      if (row.pdf_r2_key) keysToDelete.push(row.pdf_r2_key);
    }

    r2ObjectsDeleted = await deps.deleteR2Objects(keysToDelete);
    expiredRendersCleaned = await deps.markRendersDeleted(safeExpired.map((r) => r.id));
  }

  return {
    ok: true,
    staleFound: staleRows.length,
    staleRefunded,
    expiredRendersCleaned,
    r2ObjectsDeleted,
  };
}

async function handleCronRequest(req: Request): Promise<Response> {
  if (!verifyCronSecret(req)) {
    return Response.json(
      { code: "UNAUTHORIZED", message: "Invalid cron secret." },
      { status: 401 }
    );
  }
  const summary = await handleReconcile();
  return Response.json(summary, { status: 200 });
}

export async function GET(req: Request): Promise<Response> {
  return handleCronRequest(req);
}

export async function POST(req: Request): Promise<Response> {
  return handleCronRequest(req);
}
