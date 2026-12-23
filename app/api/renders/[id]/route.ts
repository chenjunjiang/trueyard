import { getSql, isValidUuid, type OrderStatus, type RenderRow } from "../../../../lib/db.ts";
import { createSignedGetUrl, DEFAULT_SIGNED_GET_EXPIRES_SEC } from "../../../../lib/r2.ts";
import type { SessionPayload } from "../route.ts";

export interface RenderWithOrderStatus extends RenderRow {
  order_status?: OrderStatus | null;
}

export interface GetRenderDeps {
  findRenderById: (renderId: string) => Promise<RenderWithOrderStatus | null>;
  createSignedGetUrl: (
    key: string,
    options?: { expiresInSec?: number; downloadFilename?: string }
  ) => Promise<string>;
  filterPlantsForZone: (params: {
    usdaZone: string;
    spaceType?: string;
    styleSlug?: string;
    lowMaintenance?: boolean;
    limit?: number;
  }) => unknown[];
  now?: () => Date;
}

export interface GetRenderResult {
  status: number;
  body: Record<string, unknown>;
}

function createDefaultGetRenderDeps(usdaMod: {
  filterPlantsForZone: GetRenderDeps["filterPlantsForZone"];
}): GetRenderDeps {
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
      return rows.length ? (rows[0] as unknown as RenderWithOrderStatus) : null;
    },
    createSignedGetUrl,
    filterPlantsForZone: usdaMod.filterPlantsForZone,
    now: () => new Date(),
  };
}

/**
 * 可测核心逻辑：属主强校验轮询与结果拉取（15 分钟短时 R2 签名 URL + 免费/付费分级返回）。
 */
export async function handleGetRender(
  renderId: string,
  session: SessionPayload | null,
  deps?: GetRenderDeps
): Promise<GetRenderResult> {
  if (!session?.userId) {
    return {
      status: 401,
      body: {
        code: "UNAUTHORIZED",
        message: "Please sign in to view your design.",
      },
    };
  }

  if (!isValidUuid(renderId)) {
    return {
      status: 404,
      body: {
        code: "RENDER_NOT_FOUND",
        message: "This design has expired or been deleted.",
      },
    };
  }

  const resolvedDeps =
    deps ?? createDefaultGetRenderDeps(await import("@/lib/usda/filter"));

  const render = await resolvedDeps.findRenderById(renderId);
  const nowMs = (resolvedDeps.now ? resolvedDeps.now() : new Date()).getTime();

  if (
    !render ||
    render.deleted_at !== null ||
    (render.expires_at && new Date(render.expires_at).getTime() <= nowMs)
  ) {
    return {
      status: 404,
      body: {
        code: "RENDER_NOT_FOUND",
        message: "This design has expired or been deleted.",
      },
    };
  }

  // 强校验属主，严防越权偷看他人房屋照片
  if (render.user_id !== session.userId) {
    return {
      status: 403,
      body: {
        code: "FORBIDDEN",
        message: "You do not have permission to view this design.",
      },
    };
  }

  // 仅当关联订单处于 paid 状态时才算已解锁，彻底封堵退款后继续下高清的套利路径
  const isUnlocked = Boolean(render.order_id) && render.order_status === "paid";
  const beforeUrl = await resolvedDeps.createSignedGetUrl(render.source_r2_key, {
    expiresInSec: DEFAULT_SIGNED_GET_EXPIRES_SEC,
  });

  let afterUrl: string | null = null;
  let hdDownloadUrl: string | null = null;

  if (render.status === "succeeded") {
    if (isUnlocked) {
      const displayKey = render.hd_r2_key || render.preview_r2_key;
      if (displayKey) {
        afterUrl = await resolvedDeps.createSignedGetUrl(displayKey, {
          expiresInSec: DEFAULT_SIGNED_GET_EXPIRES_SEC,
        });
      }
      if (render.hd_r2_key) {
        const safeStyle = render.style_slug.replace(/[^a-z0-9_-]/gi, "-");
        const safeZone = render.usda_zone.replace(/[^a-z0-9_-]/gi, "");
        hdDownloadUrl = await resolvedDeps.createSignedGetUrl(render.hd_r2_key, {
          expiresInSec: DEFAULT_SIGNED_GET_EXPIRES_SEC,
          downloadFilename: `trueyard-${safeStyle}-zone-${safeZone}.jpg`,
        });
      }
    } else if (render.preview_r2_key) {
      // 未付费态严格仅签发 768px 轻水印预览图，绝不暴露 hd_r2_key
      afterUrl = await resolvedDeps.createSignedGetUrl(render.preview_r2_key, {
        expiresInSec: DEFAULT_SIGNED_GET_EXPIRES_SEC,
      });
    }
  }

  const allPlants = resolvedDeps.filterPlantsForZone({
    usdaZone: render.usda_zone,
    spaceType: render.space_type,
    styleSlug: render.style_slug,
    lowMaintenance: render.low_maintenance,
    limit: 6,
  });
  const visiblePlants = isUnlocked ? allPlants : allPlants.slice(0, 2);

  return {
    status: 200,
    body: {
      renderId: render.id,
      status: render.status,
      usdaZone: render.usda_zone,
      zipCode: render.zip_code,
      spaceType: render.space_type,
      styleSlug: render.style_slug,
      lowMaintenance: render.low_maintenance,
      diyBudget: render.diy_budget,
      isUnlocked,
      freeRerenderUsed: render.free_rerender_used,
      errorCode: render.error_code,
      beforeUrl,
      afterUrl,
      hdDownloadUrl,
      plants: visiblePlants,
      plantsTotal: allPlants.length,
      createdAt: render.created_at,
      expiresAt: render.expires_at,
    },
  };
}

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  const [authMod, usdaMod, params] = await Promise.all([
    import("@/lib/auth"),
    import("@/lib/usda/filter"),
    context.params,
  ]);
  const session = authMod.getSessionFromRequest(req);
  const result = await handleGetRender(
    params.id,
    session,
    createDefaultGetRenderDeps(usdaMod)
  );
  return Response.json(result.body, { status: result.status });
}
