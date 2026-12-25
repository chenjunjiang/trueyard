import { randomUUID } from "node:crypto";
import { getSessionFromRequest, type SessionPayload } from "../../../lib/auth.ts";
import { getSql, isValidUuid } from "../../../lib/db.ts";
import {
  createWaffoCheckoutSession,
  encodeOrderMerchantExternalId,
  isValidPlanCode,
  type CreateWaffoCheckoutInput,
  type CreateWaffoCheckoutResult,
} from "../../../lib/waffo.ts";

export interface CheckoutDeps {
  verifyRenderOwnership?: (renderId: string, userId: string) => Promise<boolean>;
  createCheckoutSession?: (
    input: CreateWaffoCheckoutInput
  ) => Promise<CreateWaffoCheckoutResult>;
  generateCheckoutId?: () => string;
  siteUrl?: string;
}

export interface CheckoutHandlerResult {
  status: number;
  body:
    | { checkoutUrl: string; orderReference: string }
    | { code: string; message: string };
}

/** 校验指定生图记录是否属于当前登录用户且未被删除。 */
async function defaultVerifyRenderOwnership(
  renderId: string,
  userId: string
): Promise<boolean> {
  if (!isValidUuid(renderId) || !isValidUuid(userId)) {
    return false;
  }
  const sql = getSql();
  const rows = await sql`
    SELECT id
    FROM renders
    WHERE id = ${renderId}
      AND user_id = ${userId}
      AND deleted_at IS NULL
    LIMIT 1
  `;
  return rows.length > 0;
}

/**
 * 处理创建 Waffo Pancake 一次性结账会话的核心逻辑（可独立单测）。
 */
export async function handleCheckoutRequest(
  body: unknown,
  session: SessionPayload | null,
  deps: CheckoutDeps = {}
): Promise<CheckoutHandlerResult> {
  if (!session) {
    return {
      status: 401,
      body: {
        code: "UNAUTHORIZED",
        message: "Please sign in with your email to purchase a design pack.",
      },
    };
  }

  if (!body || typeof body !== "object") {
    return {
      status: 400,
      body: {
        code: "INVALID_REQUEST",
        message: "Please choose a valid design pack.",
      },
    };
  }

  const { planCode, renderId } = body as {
    planCode?: unknown;
    renderId?: unknown;
  };

  if (!isValidPlanCode(planCode)) {
    return {
      status: 400,
      body: {
        code: "INVALID_PLAN",
        message: "Invalid planCode. Choose start_999 or complete_1999.",
      },
    };
  }

  let validatedRenderId: string | null = null;
  if (renderId !== undefined && renderId !== null && renderId !== "") {
    if (typeof renderId !== "string" || !isValidUuid(renderId)) {
      return {
        status: 400,
        body: {
          code: "INVALID_RENDER_ID",
          message: "Invalid renderId format.",
        },
      };
    }

    const verifyOwnership = deps.verifyRenderOwnership ?? defaultVerifyRenderOwnership;
    const ownsRender = await verifyOwnership(renderId, session.userId);
    if (!ownsRender) {
      return {
        status: 404,
        body: {
          code: "RENDER_NOT_FOUND",
          message: "Design preview not found for this account.",
        },
      };
    }
    validatedRenderId = renderId;
  }

  const checkoutId = (deps.generateCheckoutId ?? (() => randomUUID().replace(/-/g, "")))();
  const orderMerchantExternalId = encodeOrderMerchantExternalId({
    checkoutId,
    planCode,
    userId: session.userId,
    renderId: validatedRenderId,
  });

  const siteUrl = (
    deps.siteUrl ||
    process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
    "https://trueyardai.com"
  ).replace(/\/+$/, "");

  const successUrl = validatedRenderId
    ? `${siteUrl}/result/${validatedRenderId}?checkout=success`
    : `${siteUrl}/projects?checkout=success`;

  const createSession = deps.createCheckoutSession ?? createWaffoCheckoutSession;
  const metadata: Record<string, string> = {
    userId: session.userId,
    planCode,
    ...(validatedRenderId ? { renderId: validatedRenderId } : {}),
  };

  const created = await createSession({
    planCode,
    orderMerchantExternalId,
    successUrl,
    customerEmail: session.email,
    metadata,
  });

  return {
    status: 200,
    body: {
      checkoutUrl: created.checkoutUrl,
      orderReference: created.orderReference,
    },
  };
}

/** POST /api/checkout：创建 Waffo Pancake 一次性托管结账链接。 */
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
    const result = await handleCheckoutRequest(body, session);
    return Response.json(result.body, { status: result.status });
  } catch (err) {
    console.error("[checkout] failed:", err instanceof Error ? err.message : String(err));
    return Response.json(
      {
        code: "CHECKOUT_FAILED",
        message: "Unable to start checkout right now. Please try again shortly.",
      },
      { status: 502 }
    );
  }
}
