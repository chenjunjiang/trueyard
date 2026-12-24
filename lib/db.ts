import { neon, Pool, type PoolClient } from "@neondatabase/serverless";

export type PlanCode = "start_999" | "complete_1999";
export type OrderStatus = "paid" | "refund_pending" | "refunded" | "forfeited_on_delete";
export type SpaceType = "backyard" | "front_yard" | "patio" | "garden";
export type RenderStatus = "queued" | "processing" | "succeeded" | "failed";

export interface UserRow {
  id: string;
  email: string;
  free_preview_used: boolean;
  deleted_at: string | null;
  created_at: string;
}

export interface OrderRow {
  id: string;
  user_id: string;
  mor_provider: string;
  mor_order_id: string;
  merchant_external_id?: string | null;
  plan_code: PlanCode;
  amount_cents: number;
  designs_total: number;
  designs_remaining: number;
  status: OrderStatus;
  expires_at: string;
  created_at: string;
}

export interface RenderRow {
  id: string;
  user_id: string;
  order_id: string | null;
  parent_render_id?: string | null;
  credit_charged?: boolean;
  idempotency_key: string;
  is_free_preview: boolean;
  zip_code: string;
  usda_zone: string;
  space_type: SpaceType;
  style_slug: string;
  low_maintenance: boolean;
  diy_budget: boolean;
  showcase_opt_in: boolean;
  source_r2_key: string;
  preview_r2_key: string | null;
  hd_r2_key: string | null;
  pdf_r2_key: string | null;
  free_rerender_used: boolean;
  status: RenderStatus;
  error_code: string | null;
  cost_micros: number;
  expires_at: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DailyCostLedgerRow {
  utc_date: string;
  free_cost_micros: number;
  paid_cost_micros: number;
  free_alert_sent_at: string | null;
  paid_alert_sent_at: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 校验是否为合法 UUID 字符串，避免无效参数直接打到 Postgres 触发 22P02 异常。 */
export function isValidUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/** 读取并校验 Neon Postgres 连接串（复用 take_test 快速失败模式）。 */
export function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error("DATABASE_URL is not configured. Please connect a Neon PostgreSQL database.");
  }
  return url;
}

/** 获取 Neon HTTP SQL 执行器，用于无多步事务的常规与单条 CTE 原子查询。 */
export function getSql() {
  return neon(requireDatabaseUrl());
}

/** 在 Neon Postgres 事务中执行多步原子操作，失败自动回滚并释放连接。 */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const pool = new Pool({ connectionString: requireDatabaseUrl() });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

/**
 * 付费额度原子扣减（对齐 data-model.md）：
 * 仅当订单处于 paid、未过期且 designs_remaining >= count 时扣减，杜绝并发超扣。
 */
export async function deductOrderDesignsAtomic(
  orderId: string,
  count: number
): Promise<{ deducted: boolean; designsRemaining: number | null }> {
  if (!isValidUuid(orderId) || !Number.isInteger(count) || count <= 0) {
    return { deducted: false, designsRemaining: null };
  }
  const sql = getSql();
  const rows = await sql`
    UPDATE orders
    SET designs_remaining = designs_remaining - ${count}
    WHERE id = ${orderId}
      AND designs_remaining >= ${count}
      AND status = 'paid'
      AND expires_at > NOW()
    RETURNING designs_remaining
  `;
  if (!rows.length) {
    return { deducted: false, designsRemaining: null };
  }
  return {
    deducted: true,
    designsRemaining: Number(rows[0].designs_remaining),
  };
}

/**
 * 生图失败/超时原子退还额度：
 * 将指定任务标记为 failed、清零 cost_micros，并在同一事务中：
 * - 若 credit_charged = TRUE 且有 order_id，退回 1 次付费额度；
 * - 若 credit_charged = FALSE 且有 parent_render_id（偏移重跑失败），仅回滚父记录 free_rerender_used = FALSE，绝不误加付费次数；
 * - 若为免费预览，重置 users.free_preview_used = FALSE。
 */
export async function markRenderFailedAndRefundCredit(
  renderId: string,
  errorCode: string
): Promise<boolean> {
  if (!isValidUuid(renderId)) return false;
  return withTransaction(async (client) => {
    const res = await client.query<{
      user_id: string;
      order_id: string | null;
      is_free_preview: boolean;
      parent_render_id: string | null;
      credit_charged: boolean;
    }>(
      `
      UPDATE renders
      SET status = 'failed',
          error_code = $2,
          cost_micros = 0,
          updated_at = NOW()
      WHERE id = $1
        AND status IN ('queued', 'processing')
      RETURNING user_id, order_id, is_free_preview, parent_render_id, credit_charged
      `,
      [renderId, errorCode]
    );
    if (!res.rows.length) {
      return false;
    }
    const row = res.rows[0];
    if (row.order_id) {
      if (row.credit_charged) {
        await client.query(
          `
          UPDATE orders
          SET designs_remaining = LEAST(designs_total, designs_remaining + 1)
          WHERE id = $1 AND status = 'paid'
          `,
          [row.order_id]
        );
      } else if (row.parent_render_id) {
        await client.query(
          `
          UPDATE renders
          SET free_rerender_used = FALSE,
              updated_at = NOW()
          WHERE id = $1
          `,
          [row.parent_render_id]
        );
      }
    } else if (row.is_free_preview) {
      await client.query(
        `
        UPDATE users
        SET free_preview_used = FALSE
        WHERE id = $1
        `,
        [row.user_id]
      );
      const reserveMicros = Math.max(
        1,
        Number(process.env.FREE_RENDER_RESERVE_MICROS || 30_000)
      );
      const utcDate = getUtcDateKey();
      await client.query(
        `
        UPDATE daily_cost_ledger
        SET free_cost_micros = GREATEST(0, free_cost_micros - $2)
        WHERE utc_date = $1::date
        `,
        [utcDate, reserveMicros]
      );
    }
    return true;
  });
}

/** 获取当日 UTC 日期字符串（YYYY-MM-DD），作为 daily_cost_ledger 主键。 */
export function getUtcDateKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/**
 * 检查免费层是否触发日熔断（默认 $10/天 = 10_000_000 微美元）。
 * 注意：此熔断仅拦截免费预览，绝不阻断已付费订单。
 */
export async function checkFreeDailyBudget(
  limitMicros = Number(process.env.FREE_DAILY_BUDGET_MICROS || 10_000_000)
): Promise<{ allowed: boolean; usedMicros: number; limitMicros: number }> {
  if (limitMicros <= 0) {
    return { allowed: false, usedMicros: 0, limitMicros: 0 };
  }
  const sql = getSql();
  const utcDate = getUtcDateKey();
  const rows = await sql`
    SELECT free_cost_micros
    FROM daily_cost_ledger
    WHERE utc_date = ${utcDate}::date
    LIMIT 1
  `;
  const usedMicros = rows.length ? Number(rows[0].free_cost_micros) : 0;
  return {
    allowed: usedMicros < limitMicros,
    usedMicros,
    limitMicros,
  };
}

/** 原子累加当日免费或付费生图成本（微美元），供分层熔断与告警对账使用。 */
export async function recordDailyCostAtomic(
  tier: "free" | "paid",
  costMicros: number
): Promise<DailyCostLedgerRow> {
  const safeMicros = Math.max(0, Math.round(costMicros));
  const sql = getSql();
  const utcDate = getUtcDateKey();
  const freeDelta = tier === "free" ? safeMicros : 0;
  const paidDelta = tier === "paid" ? safeMicros : 0;

  const rows = await sql`
    INSERT INTO daily_cost_ledger (utc_date, free_cost_micros, paid_cost_micros)
    VALUES (${utcDate}::date, ${freeDelta}, ${paidDelta})
    ON CONFLICT (utc_date)
    DO UPDATE SET
      free_cost_micros = daily_cost_ledger.free_cost_micros + ${freeDelta},
      paid_cost_micros = daily_cost_ledger.paid_cost_micros + ${paidDelta}
    RETURNING utc_date, free_cost_micros, paid_cost_micros, free_alert_sent_at, paid_alert_sent_at
  `;
  const r = rows[0];
  return {
    utc_date: String(r.utc_date),
    free_cost_micros: Number(r.free_cost_micros),
    paid_cost_micros: Number(r.paid_cost_micros),
    free_alert_sent_at: r.free_alert_sent_at ? new Date(r.free_alert_sent_at as string).toISOString() : null,
    paid_alert_sent_at: r.paid_alert_sent_at ? new Date(r.paid_alert_sent_at as string).toISOString() : null,
  };
}
