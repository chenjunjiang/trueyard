import { Client as QStashClient } from "@upstash/qstash";
import { verifyUploadToken } from "../../../lib/auth.ts";

/** 保障未接入 QStash 时通过 Next.js after() 在 Vercel Fluid Compute 后台完整跑完生图。 */
export const maxDuration = 300;
import {
  checkFreeDailyBudget,
  getSql,
  getUtcDateKey,
  isValidUuid,
  markRenderFailedAndRefundCredit,
  withTransaction,
  type OrderRow,
  type RenderRow,
  type SpaceType,
} from "../../../lib/db.ts";

export interface SessionPayload {
  userId: string;
  email: string;
  exp: number;
}

export interface CreateRenderBody {
  idempotencyKey?: string;
  sourceKey?: string;
  uploadToken?: string;
  zipCode?: string;
  manualZone?: string | null;
  spaceType?: string;
  styleSlug?: string;
  lowMaintenance?: boolean;
  diyBudget?: boolean;
  showcaseOptIn?: boolean;
  orderId?: string | null;
}

export interface CreateRenderResult {
  status: number;
  body: Record<string, unknown>;
}

export interface CreateRenderDeps {
  /** 从请求头或测试注入客户端 IP 哈希，用于免费层 24h 防刷限流。 */
  clientIpHash?: string;
  verifyUploadToken?: (sourceKey: string, token: string | undefined | null) => boolean;
  lookupUsdaZoneByZip: (
    zipCode: string
  ) => { zip: string; zone: string; tempRangeF: string } | null;
  isValidUsdaZone: (zone: string) => boolean;
  findRenderByIdempotencyKey: (idempotencyKey: string) => Promise<RenderRow | null>;
  findActivePaidOrder: (userId: string, preferredOrderId?: string | null) => Promise<OrderRow | null>;
  checkFreeDailyBudget: () => Promise<{ allowed: boolean; usedMicros: number; limitMicros: number }>;
  createPaidRenderAtomic: (params: {
    userId: string;
    orderId: string;
    idempotencyKey: string;
    zipCode: string;
    usdaZone: string;
    spaceType: SpaceType;
    styleSlug: string;
    lowMaintenance: boolean;
    diyBudget: boolean;
    showcaseOptIn: boolean;
    sourceR2Key: string;
  }) => Promise<{ ok: true; renderId: string } | { ok: false; reason: "NO_CREDITS" }>;
  createFreeRenderAtomic: (params: {
    userId: string;
    clientIpHash: string;
    maxFreePerIp24h: number;
    idempotencyKey: string;
    zipCode: string;
    usdaZone: string;
    spaceType: SpaceType;
    styleSlug: string;
    lowMaintenance: boolean;
    diyBudget: boolean;
    showcaseOptIn: boolean;
    sourceR2Key: string;
  }) => Promise<
    | { ok: true; renderId: string }
    | { ok: false; reason: "FREE_PREVIEW_USED" | "RATE_LIMITED" | "DAILY_BUDGET_CAP" }
  >;
  enqueueRender: (renderId: string) => Promise<void>;
  refundOnQueueFailure: (renderId: string, errorCode: string) => Promise<boolean>;
}

const ALLOWED_SPACE_TYPES = new Set<SpaceType>(["backyard", "front_yard", "patio", "garden"]);
/** 严格对齐 app/studio/page.tsx 的 12 种风格白名单，封死任意文本 Prompt 注入。 */
export const ALLOWED_STYLE_SLUGS = new Set<string>([
  "native-cottage",
  "modern-gravel",
  "clean-curb-appeal",
  "drought-desert",
  "family-lawn",
  "shade-woodland",
  "farmhouse",
  "mediterranean",
  "japanese-zen",
  "coastal",
  "pollinator-garden",
  "modern",
]);
const DEFAULT_MAX_FREE_PER_IP_24H = Number(process.env.FREE_IP_DAILY_LIMIT || 3);
const FREE_UPLOAD_SOURCE_KEY_RE = /^free\/tmp\/[0-9a-f-]{36}\.(jpg|png|webp)$/;
const FREE_RENDER_RESERVE_MICROS = Math.max(
  1,
  Number(process.env.FREE_RENDER_RESERVE_MICROS || 30_000)
);

function isPgUniqueViolation(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: unknown }).code === "23505"
  );
}

/**
 * 通过 Upstash QStash 持久入队到 /api/renders/worker；
 * 本地开发未配置 QSTASH_TOKEN 时降级为异步本地调用 worker。
 */
export async function enqueueRenderJobDefault(renderId: string): Promise<void> {
  const qstashToken = process.env.QSTASH_TOKEN?.trim();
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000")
    .trim()
    .replace(/\/+$/, "");

  if (qstashToken) {
    const client = new QStashClient({ token: qstashToken });
    await client.publishJSON({
      url: `${siteUrl}/api/renders/worker`,
      body: { renderId },
      retries: 2,
    });
    return;
  }

  // 未配置 QStash 时通过 Next.js after() 注册到平台 waitUntil 后台执行，防止 202 返回后 Serverless 冻结
  const runWorker = async () => {
    const workerMod = await import("./worker/route.ts");
    await workerMod.processRenderJob(renderId);
  };
  try {
    const nextServer = await import("next/server");
    if (typeof nextServer.after === "function") {
      nextServer.after(runWorker);
      return;
    }
  } catch {
    // 非 Next.js 请求上下文（如单测或脚本调用）回退到异步执行
  }
  void runWorker().catch(() => {});
}

function createDefaultDbDeps(
  usdaMod: {
    lookupUsdaZoneByZip: CreateRenderDeps["lookupUsdaZoneByZip"];
    isValidUsdaZone: CreateRenderDeps["isValidUsdaZone"];
  },
  clientIpHash: string
): CreateRenderDeps {
  return {
    clientIpHash,
    lookupUsdaZoneByZip: usdaMod.lookupUsdaZoneByZip,
    isValidUsdaZone: usdaMod.isValidUsdaZone,
    async findRenderByIdempotencyKey(idempotencyKey) {
      const sql = getSql();
      const rows = await sql`
        SELECT * FROM renders
        WHERE idempotency_key = ${idempotencyKey}
        LIMIT 1
      `;
      return rows.length ? (rows[0] as unknown as RenderRow) : null;
    },
    async findActivePaidOrder(userId, preferredOrderId) {
      const sql = getSql();
      if (preferredOrderId && isValidUuid(preferredOrderId)) {
        const rows = await sql`
          SELECT * FROM orders
          WHERE id = ${preferredOrderId}
            AND user_id = ${userId}
            AND status = 'paid'
            AND designs_remaining > 0
            AND expires_at > NOW()
          LIMIT 1
        `;
        if (rows.length) return rows[0] as unknown as OrderRow;
      }
      const rows = await sql`
        SELECT * FROM orders
        WHERE user_id = ${userId}
          AND status = 'paid'
          AND designs_remaining > 0
          AND expires_at > NOW()
        ORDER BY expires_at ASC, created_at ASC
        LIMIT 1
      `;
      return rows.length ? (rows[0] as unknown as OrderRow) : null;
    },
    checkFreeDailyBudget: () => checkFreeDailyBudget(),
    async createPaidRenderAtomic(params) {
      return withTransaction(async (client) => {
        const deduct = await client.query<{ expires_at: string }>(
          `
          UPDATE orders
          SET designs_remaining = designs_remaining - 1
          WHERE id = $1
            AND user_id = $2
            AND designs_remaining >= 1
            AND status = 'paid'
            AND expires_at > NOW()
          RETURNING expires_at
          `,
          [params.orderId, params.userId]
        );
        if (!deduct.rows.length) {
          return { ok: false as const, reason: "NO_CREDITS" as const };
        }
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
            params.userId,
            params.orderId,
            params.idempotencyKey,
            params.zipCode,
            params.usdaZone,
            params.spaceType,
            params.styleSlug,
            params.lowMaintenance,
            params.diyBudget,
            params.showcaseOptIn,
            params.sourceR2Key,
            deduct.rows[0].expires_at,
          ]
        );
        return { ok: true as const, renderId: inserted.rows[0].id };
      });
    },
    async createFreeRenderAtomic(params) {
      const limitMicros = Number(process.env.FREE_DAILY_BUDGET_MICROS || 10_000_000);
      const utcDate = getUtcDateKey();

      return withTransaction(async (client) => {
        if (limitMicros <= 0) {
          await client.query("ROLLBACK");
          return { ok: false as const, reason: "DAILY_BUDGET_CAP" as const };
        }

        // 1. 先原子锁定用户 1 次免费预览资格（未通过立即 ROLLBACK，绝不消耗日预算）
        const userLock = await client.query<{ id: string }>(
          `
          UPDATE users
          SET free_preview_used = TRUE
          WHERE id = $1
            AND free_preview_used = FALSE
            AND deleted_at IS NULL
          RETURNING id
          `,
          [params.userId]
        );
        if (!userLock.rows.length) {
          await client.query("ROLLBACK");
          return { ok: false as const, reason: "FREE_PREVIEW_USED" as const };
        }

        // 2. 再检查 IP 24 小时免费限流窗口（超限立即 ROLLBACK，回滚用户锁且不消耗日预算）
        if (params.clientIpHash) {
          const guardRes = await client.query<{ free_count: number; expired: boolean }>(
            `
            SELECT free_count, (window_start < NOW() - INTERVAL '24 hours') AS expired
            FROM abuse_guards
            WHERE key_hash = $1
            FOR UPDATE
            `,
            [params.clientIpHash]
          );
          if (guardRes.rows.length) {
            const { free_count, expired } = guardRes.rows[0];
            if (!expired && Number(free_count) >= params.maxFreePerIp24h) {
              await client.query("ROLLBACK");
              return { ok: false as const, reason: "RATE_LIMITED" as const };
            }
          }
        }

        // 3. 前两项全部通过后，最后才原子预占当日免费层预算（超限立即 ROLLBACK，回滚用户锁）
        await client.query(
          `
          INSERT INTO daily_cost_ledger (utc_date, free_cost_micros, paid_cost_micros)
          VALUES ($1::date, 0, 0)
          ON CONFLICT (utc_date) DO NOTHING
          `,
          [utcDate]
        );
        const budgetReserve = await client.query<{ free_cost_micros: string }>(
          `
          UPDATE daily_cost_ledger
          SET free_cost_micros = free_cost_micros + $2
          WHERE utc_date = $1::date
            AND free_cost_micros + $2 <= $3
          RETURNING free_cost_micros
          `,
          [utcDate, FREE_RENDER_RESERVE_MICROS, limitMicros]
        );
        if (!budgetReserve.rows.length) {
          await client.query("ROLLBACK");
          return { ok: false as const, reason: "DAILY_BUDGET_CAP" as const };
        }

        if (params.clientIpHash) {
          await client.query(
            `
            INSERT INTO abuse_guards (key_hash, free_count, window_start)
            VALUES ($1, 1, NOW())
            ON CONFLICT (key_hash)
            DO UPDATE SET
              free_count = CASE
                WHEN abuse_guards.window_start < NOW() - INTERVAL '24 hours' THEN 1
                ELSE abuse_guards.free_count + 1
              END,
              window_start = CASE
                WHEN abuse_guards.window_start < NOW() - INTERVAL '24 hours' THEN NOW()
                ELSE abuse_guards.window_start
              END
            `,
            [params.clientIpHash]
          );
        }

        const inserted = await client.query<{ id: string }>(
          `
          INSERT INTO renders (
            user_id, order_id, idempotency_key, is_free_preview,
            zip_code, usda_zone, space_type, style_slug,
            low_maintenance, diy_budget, showcase_opt_in,
            source_r2_key, status, expires_at
          )
          VALUES (
            $1, NULL, $2, TRUE,
            $3, $4, $5, $6,
            $7, $8, $9,
            $10, 'queued', NOW() + INTERVAL '7 days'
          )
          RETURNING id
          `,
          [
            params.userId,
            params.idempotencyKey,
            params.zipCode,
            params.usdaZone,
            params.spaceType,
            params.styleSlug,
            params.lowMaintenance,
            params.diyBudget,
            params.showcaseOptIn,
            params.sourceR2Key,
          ]
        );

        return { ok: true as const, renderId: inserted.rows[0].id };
      });
    },
    enqueueRender: enqueueRenderJobDefault,
    refundOnQueueFailure: markRenderFailedAndRefundCredit,
  };
}

/**
 * 可测核心逻辑：创建生图任务（含幂等、USDA Zone 解析、分层日熔断与 QStash 入队）。
 */
export async function handleCreateRender(
  body: CreateRenderBody,
  session: SessionPayload | null,
  deps?: CreateRenderDeps
): Promise<CreateRenderResult> {
  if (!session?.userId) {
    return {
      status: 401,
      body: {
        code: "UNAUTHORIZED",
        message: "Please sign in with your email code to continue.",
      },
    };
  }

  const idempotencyKey = (body.idempotencyKey ?? "").trim();
  const sourceKey = (body.sourceKey ?? "").trim();
  const spaceType = (body.spaceType ?? "").trim() as SpaceType;
  const styleSlug = (body.styleSlug ?? "").trim();

  if (!idempotencyKey || idempotencyKey.length > 128) {
    return {
      status: 400,
      body: {
        code: "INVALID_IDEMPOTENCY_KEY",
        message: "Missing or invalid idempotencyKey.",
      },
    };
  }
  const resolvedDeps =
    deps ??
    createDefaultDbDeps(await import("@/lib/usda/filter"), "");

  const verifyToken = resolvedDeps.verifyUploadToken ?? verifyUploadToken;
  if (!FREE_UPLOAD_SOURCE_KEY_RE.test(sourceKey) || !verifyToken(sourceKey, body.uploadToken)) {
    return {
      status: 403,
      body: {
        code: "INVALID_SOURCE_KEY",
        message: "Invalid or expired upload key. Please upload your yard photo again.",
      },
    };
  }
  if (!ALLOWED_SPACE_TYPES.has(spaceType)) {
    return {
      status: 400,
      body: {
        code: "INVALID_SPACE_TYPE",
        message: "Unsupported space type.",
      },
    };
  }
  if (!ALLOWED_STYLE_SLUGS.has(styleSlug)) {
    return {
      status: 400,
      body: {
        code: "INVALID_STYLE_SLUG",
        message: "Please select a valid landscape style.",
      },
    };
  }

  // 1. 幂等查重：若该 idempotencyKey 已建单，直接返回原 renderId，绝不重复扣费或入队
  const existing = await resolvedDeps.findRenderByIdempotencyKey(idempotencyKey);
  if (existing) {
    if (existing.user_id !== session.userId) {
      return {
        status: 403,
        body: {
          code: "FORBIDDEN",
          message: "Idempotency key belongs to another account.",
        },
      };
    }
    return {
      status: 202,
      body: {
        renderId: existing.id,
        status: existing.status,
        usdaZone: existing.usda_zone,
      },
    };
  }

  // 2. 解析 zipCode -> usdaZone（或校验 manualZone）
  let usdaZone = "";
  let normalizedZip = (body.zipCode ?? "").trim();
  const manualZone = body.manualZone ? body.manualZone.trim().toLowerCase() : "";

  if (manualZone) {
    if (!resolvedDeps.isValidUsdaZone(manualZone)) {
      return {
        status: 400,
        body: {
          code: "INVALID_USDA_ZONE",
          message: "Please select a valid USDA Hardiness Zone (3a–11b).",
        },
      };
    }
    usdaZone = manualZone;
    if (!normalizedZip) {
      normalizedZip = `manual:${manualZone}`;
    }
  } else {
    const matched = resolvedDeps.lookupUsdaZoneByZip(normalizedZip);
    if (!matched) {
      return {
        status: 400,
        body: {
          code: "INVALID_ZIP_CODE",
          message:
            "We could not match that US ZIP code. Please double-check or choose your USDA zone manually.",
        },
      };
    }
    usdaZone = matched.zone;
    normalizedZip = matched.zip;
  }

  const lowMaintenance = body.lowMaintenance ?? true;
  const diyBudget = body.diyBudget ?? true;
  const showcaseOptIn = body.showcaseOptIn ?? false;

  // 3. 判断走付费订单还是免费预览
  const activeOrder = await resolvedDeps.findActivePaidOrder(session.userId, body.orderId);
  let renderId = "";

  if (activeOrder) {
    // 付费生图：绝不受免费层 $10/天 熔断阻断！
    let paidRes: { ok: true; renderId: string } | { ok: false; reason: "NO_CREDITS" };
    try {
      paidRes = await resolvedDeps.createPaidRenderAtomic({
        userId: session.userId,
        orderId: activeOrder.id,
        idempotencyKey,
        zipCode: normalizedZip,
        usdaZone,
        spaceType,
        styleSlug,
        lowMaintenance,
        diyBudget,
        showcaseOptIn,
        sourceR2Key: sourceKey,
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        const raced = await resolvedDeps.findRenderByIdempotencyKey(idempotencyKey);
        if (raced) {
          if (raced.user_id !== session.userId) {
            return {
              status: 403,
              body: {
                code: "FORBIDDEN",
                message: "Idempotency key belongs to another account.",
              },
            };
          }
          return {
            status: 202,
            body: {
              renderId: raced.id,
              status: raced.status,
              usdaZone: raced.usda_zone,
            },
          };
        }
      }
      throw err;
    }
    if (!paidRes.ok) {
      return {
        status: 402,
        body: {
          code: "INSUFFICIENT_CREDITS",
          message: "No remaining HD designs in your pack. Unlock another one-time pack to continue.",
        },
      };
    }
    renderId = paidRes.renderId;
  } else {
    // 免费预览：先查免费层日熔断（默认 $10/天），再原子预占并锁定免费资格与 IP 限流
    const budget = await resolvedDeps.checkFreeDailyBudget();
    if (!budget.allowed) {
      return {
        status: 503,
        body: {
          code: "DAILY_BUDGET_CAP",
          message: "High demand today — please try again shortly.",
        },
      };
    }

    let freeRes:
      | { ok: true; renderId: string }
      | { ok: false; reason: "FREE_PREVIEW_USED" | "RATE_LIMITED" | "DAILY_BUDGET_CAP" };
    try {
      freeRes = await resolvedDeps.createFreeRenderAtomic({
        userId: session.userId,
        clientIpHash: resolvedDeps.clientIpHash ?? "",
        maxFreePerIp24h: DEFAULT_MAX_FREE_PER_IP_24H,
        idempotencyKey,
        zipCode: normalizedZip,
        usdaZone,
        spaceType,
        styleSlug,
        lowMaintenance,
        diyBudget,
        showcaseOptIn,
        sourceR2Key: sourceKey,
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        const raced = await resolvedDeps.findRenderByIdempotencyKey(idempotencyKey);
        if (raced) {
          if (raced.user_id !== session.userId) {
            return {
              status: 403,
              body: {
                code: "FORBIDDEN",
                message: "Idempotency key belongs to another account.",
              },
            };
          }
          return {
            status: 202,
            body: {
              renderId: raced.id,
              status: raced.status,
              usdaZone: raced.usda_zone,
            },
          };
        }
      }
      throw err;
    }
    if (!freeRes.ok) {
      if (freeRes.reason === "DAILY_BUDGET_CAP") {
        return {
          status: 503,
          body: {
            code: "DAILY_BUDGET_CAP",
            message: "High demand today — please try again shortly.",
          },
        };
      }
      if (freeRes.reason === "RATE_LIMITED") {
        return {
          status: 429,
          body: {
            code: "RATE_LIMITED",
            message: "Too many free preview requests from this network today. Please try again tomorrow.",
          },
        };
      }
      return {
        status: 402,
        body: {
          code: "FREE_PREVIEW_USED",
          message: "Your free preview has been used. Unlock a one-time pack to generate more.",
        },
      };
    }
    renderId = freeRes.renderId;
  }

  // 4. 持久入队 Upstash QStash；入队失败立即原子退额
  try {
    await resolvedDeps.enqueueRender(renderId);
  } catch {
    await resolvedDeps.refundOnQueueFailure(renderId, "QUEUE_PUBLISH_FAILED");
    return {
      status: 503,
      body: {
        code: "QUEUE_UNAVAILABLE",
        message: "Our rendering queue is temporarily busy. No design was used — please retry.",
      },
    };
  }

  return {
    status: 202,
    body: {
      renderId,
      status: "queued",
      usdaZone,
    },
  };
}

export async function POST(req: Request): Promise<Response> {
  const [authMod, usdaMod] = await Promise.all([
    import("@/lib/auth"),
    import("@/lib/usda/filter"),
  ]);

  const session = authMod.getSessionFromRequest(req);
  let body: CreateRenderBody;
  try {
    body = (await req.json()) as CreateRenderBody;
  } catch {
    return Response.json(
      { code: "INVALID_JSON", message: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const realIp = authMod.extractTrustedClientIp(req);
  const clientIpHash = authMod.hashClientKey(`render_free:${realIp}`);

  const result = await handleCreateRender(
    body,
    session,
    createDefaultDbDeps(usdaMod, clientIpHash)
  );
  return Response.json(result.body, { status: result.status });
}
