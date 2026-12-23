import {
  buildSessionCookieHeader,
  getSessionFromRequest,
  type SessionPayload,
} from "../../../../lib/auth.ts";
import { getSql, isValidUuid, withTransaction } from "../../../../lib/db.ts";
import { deleteObjectKeys, deleteObjectsByPrefix } from "../../../../lib/r2.ts";

export interface DeleteAccountDbSummary {
  deletedRendersCount: number;
  forfeitedOrdersCount: number;
}

export interface DeleteAccountDeps {
  listUserRenderKeys?: (userId: string) => Promise<string[]>;
  findReferencedKeysByOtherActiveRenders?: (
    keys: string[],
    userId: string
  ) => Promise<Set<string>>;
  deleteObjectsByPrefix?: (prefix: string) => Promise<number>;
  deleteObjectKeys?: (keys: string[]) => Promise<number>;
  markAccountDeletedInTransaction?: (userId: string) => Promise<DeleteAccountDbSummary>;
}

export interface DeleteAccountResult {
  status: number;
  headers?: Record<string, string>;
  body:
    | {
        ok: true;
        deletedObjectsCount: number;
        deletedRendersCount: number;
        forfeitedOrdersCount: number;
      }
    | { code: string; message: string };
}

/** 查询该用户所有生图记录关联的 R2 对象键（包含可能位于 free/tmp/ 下的源图）。 */
async function defaultListUserRenderKeys(userId: string): Promise<string[]> {
  if (!isValidUuid(userId)) return [];
  const sql = getSql();
  const rows = await sql`
    SELECT source_r2_key, preview_r2_key, hd_r2_key, pdf_r2_key
    FROM renders
    WHERE user_id = ${userId}
  `;

  const keys: string[] = [];
  for (const row of rows) {
    for (const col of ["source_r2_key", "preview_r2_key", "hd_r2_key", "pdf_r2_key"] as const) {
      const value = row[col];
      if (typeof value === "string" && value.trim()) {
        keys.push(value.trim());
      }
    }
  }
  return [...new Set(keys)];
}

/** 校验额外 R2 key 不会越权命中其他用户的隔离前缀（paid/<otherUid>/ 或 free/<otherUid>/）。 */
function isKeySafeForUserDeletion(key: string, userId: string): boolean {
  if (!key || key.includes("..") || key.startsWith("/")) return false;
  if (key.startsWith(`free/${userId}/`) || key.startsWith(`paid/${userId}/`)) {
    return true;
  }
  if (key.startsWith("free/tmp/")) {
    return true;
  }
  return false;
}

/** 查询给定 key 列表中是否仍被其他未删除（deleted_at IS NULL）的生图记录引用。 */
async function defaultFindReferencedKeysByOtherActiveRenders(
  keys: string[],
  userId: string
): Promise<Set<string>> {
  const uniqueKeys = [...new Set(keys.filter(Boolean))];
  if (!uniqueKeys.length) return new Set();
  const sql = getSql();
  const rows = await sql`
    SELECT source_r2_key, preview_r2_key, hd_r2_key, pdf_r2_key
    FROM renders
    WHERE deleted_at IS NULL
      AND user_id <> ${userId}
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
      const value = row[col];
      if (typeof value === "string" && candidateSet.has(value)) {
        referenced.add(value);
      }
    }
  }
  return referenced;
}

/**
 * 在单个 Postgres 事务中软标记用户与生图记录为已删除、匿名化邮箱以便同邮箱干净重注册、
 * 作废活跃订单剩余额度，并严格保留 orders 匿名税务记录（绝不 DELETE orders）。
 */
async function defaultMarkAccountDeletedInTransaction(
  userId: string
): Promise<DeleteAccountDbSummary> {
  return withTransaction(async (client) => {
    const rendersRes = await client.query(
      `
      UPDATE renders
      SET deleted_at = NOW(),
          updated_at = NOW()
      WHERE user_id = $1
        AND deleted_at IS NULL
      `,
      [userId]
    );

    await client.query(
      `
      UPDATE users
      SET deleted_at = NOW(),
          email = 'deleted+' || id::text || '@deleted.local'
      WHERE id = $1
        AND deleted_at IS NULL
      `,
      [userId]
    );

    const ordersRes = await client.query(
      `
      UPDATE orders
      SET status = 'forfeited_on_delete',
          designs_remaining = 0
      WHERE user_id = $1
        AND status IN ('paid', 'refund_pending')
      `,
      [userId]
    );

    return {
      deletedRendersCount: rendersRes.rowCount ?? 0,
      forfeitedOrdersCount: ordersRes.rowCount ?? 0,
    };
  });
}

/**
 * 处理 DELETE 二次确认永久删图与删号的核心逻辑（可独立单测）。
 * 1. 强校验 confirmText === "DELETE"（非精确匹配立即 400 拒绝，不触碰 R2 与 DB）；
 * 2. 先在 DB 事务置 renders.deleted_at、users.deleted_at、匿名化邮箱并冻结订单，截断在途 Worker 写入；
 * 3. 再清空 R2 下 free/<uid>/、paid/<uid>/ 及安全的未被引用的额外 key（绝不删其他用户前缀）。
 */
export async function handleDeleteAccountRequest(
  body: unknown,
  session: SessionPayload | null,
  deps: DeleteAccountDeps = {}
): Promise<DeleteAccountResult> {
  if (!session) {
    return {
      status: 401,
      body: {
        code: "UNAUTHORIZED",
        message: "Please sign in to delete your photos and account.",
      },
    };
  }

  const confirmText =
    body && typeof body === "object"
      ? (body as { confirmText?: unknown }).confirmText
      : undefined;

  if (confirmText !== "DELETE") {
    return {
      status: 400,
      body: {
        code: "CONFIRMATION_REQUIRED",
        message:
          'Please type "DELETE" in all caps to permanently delete all your photos and account.',
      },
    };
  }

  const userId = session.userId;
  const freePrefix = `free/${userId}/`;
  const paidPrefix = `paid/${userId}/`;

  const listKeys = deps.listUserRenderKeys ?? defaultListUserRenderKeys;
  const findReferenced =
    deps.findReferencedKeysByOtherActiveRenders ??
    (deps.listUserRenderKeys ? undefined : defaultFindReferencedKeysByOtherActiveRenders);
  const deleteByPrefix = deps.deleteObjectsByPrefix ?? deleteObjectsByPrefix;
  const deleteKeys = deps.deleteObjectKeys ?? deleteObjectKeys;
  const markDeleted =
    deps.markAccountDeletedInTransaction ?? defaultMarkAccountDeletedInTransaction;

  // 1. 先收集该用户关联的 R2 key
  const renderKeys = await listKeys(userId);

  // 2. 先在 DB 事务中软删 renders/users、匿名化邮箱并冻结订单，防止并发 Worker 继续落盘
  const dbSummary = await markDeleted(userId);

  // 3. 过滤额外 key：严禁删除其他用户前缀（paid/<otherUid>/、free/<otherUid>/）或仍被其他未删记录引用的 key
  const candidateExtraKeys = renderKeys.filter(
    (key) =>
      !key.startsWith(freePrefix) &&
      !key.startsWith(paidPrefix) &&
      isKeySafeForUserDeletion(key, userId)
  );
  const referencedExtraKeys =
    candidateExtraKeys.length && findReferenced
      ? await findReferenced(candidateExtraKeys, userId)
      : new Set<string>();
  const safeExtraKeys = candidateExtraKeys.filter((key) => !referencedExtraKeys.has(key));

  // 4. 清空 R2 对象
  const deletedFree = await deleteByPrefix(freePrefix);
  const deletedPaid = await deleteByPrefix(paidPrefix);
  const deletedExtra = safeExtraKeys.length ? await deleteKeys(safeExtraKeys) : 0;

  return {
    status: 200,
    headers: {
      "Set-Cookie": buildSessionCookieHeader("", 0),
    },
    body: {
      ok: true,
      deletedObjectsCount: deletedFree + deletedPaid + deletedExtra,
      deletedRendersCount: dbSummary.deletedRendersCount,
      forfeitedOrdersCount: dbSummary.forfeitedOrdersCount,
    },
  };
}

/** POST /api/projects/delete：DELETE 二次确认永久删图并注销账号（保留匿名订单税务记录）。 */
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
    const result = await handleDeleteAccountRequest(body, session);
    return Response.json(result.body, {
      status: result.status,
      headers: result.headers,
    });
  } catch {
    return Response.json(
      {
        code: "DELETE_ACCOUNT_FAILED",
        message: "Unable to delete your photos right now. Please try again.",
      },
      { status: 500 }
    );
  }
}
