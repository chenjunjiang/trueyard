import { getSessionFromRequest, type SessionPayload } from "../../../lib/auth.ts";
import { getSql } from "../../../lib/db.ts";
import { createSignedGetUrl } from "../../../lib/r2.ts";

interface OrderDbRow {
  id: string;
  mor_order_id: string;
  plan_code: string;
  amount_cents: number;
  designs_total: number;
  designs_remaining: number;
  status: string;
  created_at: string;
  expires_at: string;
}

interface RenderDbRow {
  id: string;
  space_type: string;
  style_slug: string;
  zip_code: string;
  usda_zone: string;
  status: string;
  order_id: string | null;
  preview_r2_key: string | null;
  hd_r2_key: string | null;
  created_at: string;
}

export interface ProjectsRouteDeps {
  listOrders?: (userId: string) => Promise<OrderDbRow[]>;
  listRenders?: (userId: string) => Promise<RenderDbRow[]>;
  signGetUrl?: (key: string) => Promise<string>;
}

async function defaultListOrders(userId: string): Promise<OrderDbRow[]> {
  const sql = getSql();
  const rows = await sql`
    SELECT id, mor_order_id, plan_code, amount_cents, designs_total, designs_remaining, status, created_at, expires_at
    FROM orders
    WHERE user_id = ${userId}
    ORDER BY created_at DESC
    LIMIT 20
  `;
  return rows.map((r) => ({
    id: String(r.id),
    mor_order_id: String(r.mor_order_id),
    plan_code: String(r.plan_code),
    amount_cents: Number(r.amount_cents),
    designs_total: Number(r.designs_total),
    designs_remaining: Number(r.designs_remaining),
    status: String(r.status),
    created_at: new Date(r.created_at as string).toISOString(),
    expires_at: new Date(r.expires_at as string).toISOString(),
  }));
}

async function defaultListRenders(userId: string): Promise<RenderDbRow[]> {
  const sql = getSql();
  const rows = await sql`
    SELECT id, space_type, style_slug, zip_code, usda_zone, status, order_id, preview_r2_key, hd_r2_key, created_at
    FROM renders
    WHERE user_id = ${userId}
      AND deleted_at IS NULL
      AND status <> 'failed'
    ORDER BY created_at DESC
    LIMIT 30
  `;
  return rows.map((r) => ({
    id: String(r.id),
    space_type: String(r.space_type),
    style_slug: String(r.style_slug),
    zip_code: String(r.zip_code),
    usda_zone: String(r.usda_zone),
    status: String(r.status),
    order_id: r.order_id ? String(r.order_id) : null,
    preview_r2_key: r.preview_r2_key ? String(r.preview_r2_key) : null,
    hd_r2_key: r.hd_r2_key ? String(r.hd_r2_key) : null,
    created_at: new Date(r.created_at as string).toISOString(),
  }));
}

/** 查询当前登录用户的历史订单与未删除设计记录。 */
export async function handleGetProjects(
  session: SessionPayload | null,
  deps: ProjectsRouteDeps = {}
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!session) {
    return {
      status: 401,
      body: { code: "UNAUTHORIZED", message: "Please verify your email to view your orders and designs." },
    };
  }

  const listOrders = deps.listOrders ?? defaultListOrders;
  const listRenders = deps.listRenders ?? defaultListRenders;
  const signGetUrl = deps.signGetUrl ?? ((key: string) => createSignedGetUrl(key));

  const [orders, renders] = await Promise.all([
    listOrders(session.userId),
    listRenders(session.userId),
  ]);

  const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
  const nowMs = Date.now();

  const mappedOrders = orders.map((o) => {
    const createdMs = new Date(o.created_at).getTime();
    const refundable =
      o.status === "paid" &&
      o.designs_remaining === o.designs_total &&
      Number.isFinite(createdMs) &&
      nowMs - createdMs <= fourteenDaysMs;
    return {
      id: o.id,
      morOrderId: o.mor_order_id,
      planCode: o.plan_code,
      amountCents: o.amount_cents,
      designsTotal: o.designs_total,
      designsRemaining: o.designs_remaining,
      status: o.status,
      createdAt: o.created_at,
      expiresAt: o.expires_at,
      refundable,
    };
  });

  const mappedRenders = await Promise.all(
    renders
      .filter((r) => r.status !== "failed")
      .map(async (r) => {
      const thumbKey = r.preview_r2_key || r.hd_r2_key;
      let thumbnailUrl: string | null = null;
      if (thumbKey) {
        try {
          thumbnailUrl = await signGetUrl(thumbKey);
        } catch {
          thumbnailUrl = null;
        }
      }
      return {
        id: r.id,
        spaceType: r.space_type,
        styleSlug: r.style_slug,
        zipCode: r.zip_code,
        usdaZone: r.usda_zone,
        status: r.status,
        isUnlocked: Boolean(r.order_id),
        thumbnailUrl,
        createdAt: r.created_at,
      };
    })
  );

  return {
    status: 200,
    body: {
      email: session.email,
      orders: mappedOrders,
      renders: mappedRenders,
    },
  };
}

export async function GET(req: Request) {
  const session = getSessionFromRequest(req);
  try {
    const result = await handleGetProjects(session);
    return Response.json(result.body, { status: result.status });
  } catch {
    return Response.json(
      { code: "INTERNAL_ERROR", message: "Unable to load your projects right now." },
      { status: 500 }
    );
  }
}
