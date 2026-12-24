import { timingSafeEqual } from "node:crypto";
import { getSql, markRenderFailedAndRefundCredit } from "../../../../lib/db.ts";
import { deleteObjectKeys, listObjectsOlderThan } from "../../../../lib/r2.ts";

export interface ExpiredFreeRenderRecord {
  id: string;
  user_id?: string;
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
  findReferencedKeys?: (keys: string[], excludeRenderIds: string[]) => Promise<Set<string>>;
  listOrphanTmpObjects?: (prefix: string, olderThanMs: number) => Promise<string[]>;
  deleteR2Objects: (keys: string[]) => Promise<number>;
  markRendersDeleted: (renderIds: string[]) => Promise<number>;
}

export interface ReconcileSummary {
  ok: true;
  staleFound: number;
  staleRefunded: number;
  expiredRendersCleaned: number;
  r2ObjectsDeleted: number;
  cleanedOrphanTmpCount: number;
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
      // 7 分钟阈值严格大于 Worker maxDuration (300s)，避免误杀仍在运行的合法生图任务
      const rows = await sql`
        SELECT id
        FROM renders
        WHERE status IN ('queued', 'processing')
          AND updated_at < NOW() - INTERVAL '7 minutes'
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
        SELECT id, user_id, order_id, source_r2_key, preview_r2_key, hd_r2_key, pdf_r2_key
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
        user_id: row.user_id ? String(row.user_id) : undefined,
        order_id: row.order_id ? String(row.order_id) : null,
        source_r2_key: String(row.source_r2_key),
        preview_r2_key: row.preview_r2_key ? String(row.preview_r2_key) : null,
        hd_r2_key: row.hd_r2_key ? String(row.hd_r2_key) : null,
        pdf_r2_key: row.pdf_r2_key ? String(row.pdf_r2_key) : null,
      }));
    },
    async findReferencedKeys(keys, excludeRenderIds) {
      const uniqueKeys = [...new Set(keys.filter(Boolean))];
      if (!uniqueKeys.length) return new Set();
      const sql = getSql();
      const rows = await sql`
        SELECT source_r2_key, preview_r2_key, hd_r2_key, pdf_r2_key
        FROM renders
        WHERE deleted_at IS NULL
          AND NOT (id = ANY(${excludeRenderIds}::uuid[]))
          AND (
            source_r2_key = ANY(${uniqueKeys}::text[])
            OR preview_r2_key = ANY(${uniqueKeys}::text[])
            OR hd_r2_key = ANY(${uniqueKeys}::text[])
            OR pdf_r2_key = ANY(${uniqueKeys}::text[])
          )
      `;
      const referenced = new Set<string>();
      const candidateSet = new Set(uniqueKeys);
      for (const row of rows) {
        for (const col of ["source_r2_key", "preview_r2_key", "hd_r2_key", "pdf_r2_key"] as const) {
          const val = row[col];
          if (typeof val === "string" && candidateSet.has(val)) {
            referenced.add(val);
          }
        }
      }
      return referenced;
    },
    listOrphanTmpObjects: listObjectsOlderThan,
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
    const expiredIds = safeExpired.map((r) => r.id);
    const candidateKeys: string[] = [];
    for (const row of safeExpired) {
      const rowKeys = [row.source_r2_key, row.preview_r2_key, row.hd_r2_key, row.pdf_r2_key];
      for (const key of rowKeys) {
        if (!key) continue;
        // 严禁在免费过期清理中误删任何 paid/ 前缀对象或其他用户的 free/<otherUid>/ 前缀对象
        if (key.startsWith("paid/")) continue;
        if (
          row.user_id &&
          key.startsWith("free/") &&
          !key.startsWith("free/tmp/") &&
          !key.startsWith(`free/${row.user_id}/`)
        ) {
          continue;
        }
        candidateKeys.push(key);
      }
    }

    const referencedKeys =
      candidateKeys.length && deps.findReferencedKeys
        ? await deps.findReferencedKeys(candidateKeys, expiredIds)
        : new Set<string>();
    const keysToDelete = candidateKeys.filter((k) => !referencedKeys.has(k));

    r2ObjectsDeleted = keysToDelete.length ? await deps.deleteR2Objects(keysToDelete) : 0;
    expiredRendersCleaned = await deps.markRendersDeleted(expiredIds);
  }

  // 3. 清理超过 24 小时且未被未删除 renders 引用的 free/tmp/ 孤儿临时对象
  let cleanedOrphanTmpCount = 0;
  if (deps.listOrphanTmpObjects) {
    const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
    const oldTmpKeys = (
      await deps.listOrphanTmpObjects("free/tmp/", TWENTY_FOUR_HOURS_MS)
    ).filter((k) => k.startsWith("free/tmp/"));

    if (oldTmpKeys.length > 0) {
      const referencedTmpKeys = deps.findReferencedKeys
        ? await deps.findReferencedKeys(oldTmpKeys, [])
        : new Set<string>();
      const orphanKeys = oldTmpKeys.filter((k) => !referencedTmpKeys.has(k));
      if (orphanKeys.length > 0) {
        cleanedOrphanTmpCount = await deps.deleteR2Objects(orphanKeys);
        r2ObjectsDeleted += cleanedOrphanTmpCount;
      }
    }
  }

  return {
    ok: true,
    staleFound: staleRows.length,
    staleRefunded,
    expiredRendersCleaned,
    r2ObjectsDeleted,
    cleanedOrphanTmpCount,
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
