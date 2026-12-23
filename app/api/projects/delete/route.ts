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

/**
 * 在单个 Postgres 事务中软标记用户与生图记录为已删除、作废活跃订单剩余额度，
 * 并严格保留 orders 匿名税务记录（绝不 DELETE orders）。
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
      SET deleted_at = NOW()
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
 * 2. 清空 R2 下 free/<uid>/、paid/<uid>/ 及 renders 关联的其余 key；
 * 3. 在事务中置 renders.deleted_at、users.deleted_at，活跃订单置 forfeited_on_delete 且保留匿名税务记录。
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
  const deleteByPrefix = deps.deleteObjectsByPrefix ?? deleteObjectsByPrefix;
  const deleteKeys = deps.deleteObjectKeys ?? deleteObjectKeys;

  const renderKeys = await listKeys(userId);
  const extraKeys = renderKeys.filter(
    (key) => !key.startsWith(freePrefix) && !key.startsWith(paidPrefix)
  );

  const deletedFree = await deleteByPrefix(freePrefix);
  const deletedPaid = await deleteByPrefix(paidPrefix);
  const deletedExtra = extraKeys.length ? await deleteKeys(extraKeys) : 0;

  const markDeleted =
    deps.markAccountDeletedInTransaction ?? defaultMarkAccountDeletedInTransaction;
  const dbSummary = await markDeleted(userId);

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
