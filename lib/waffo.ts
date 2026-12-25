import { createPrivateKey, sign as cryptoSign, type KeyObject } from "node:crypto";
import type { PlanCode } from "./db.ts";

/** Waffo Pancake API 基础地址（对齐 take_test 接入规范）。 */
export const WAFFO_API_BASE = "https://api.waffo.ai";

/** Waffo Pancake 一次性托管结账建单路径。 */
export const WAFFO_CHECKOUT_PATH = "/v1/actions/checkout/create-session";

/** Waffo Pancake 默认退款路径（可通过 WAFFO_REFUND_PATH 环境变量覆盖）。 */
export const WAFFO_DEFAULT_REFUND_PATH = "/v1/actions/refund/create";

/** Webhook 防重放时间窗口：5 分钟（毫秒）。 */
export const WAFFO_WEBHOOK_MAX_AGE_MS = 5 * 60_000;

/** 付费订单默认保留天数（对应 R2 paid/ 自动清理周期）。 */
export const PAID_ORDER_RETENTION_DAYS = 180;

/** 套餐目录定义（仅一次性项目包，绝无订阅字段）。 */
export interface PlanCatalogItem {
  planCode: PlanCode;
  name: string;
  amountCents: number;
  designsTotal: number;
  retentionDays: number;
  productIdEnv: "WAFFO_PRODUCT_ID_START" | "WAFFO_PRODUCT_ID_COMPLETE";
}

export const PLAN_CATALOG: Record<PlanCode, PlanCatalogItem> = {
  start_999: {
    planCode: "start_999",
    name: "TrueYard Start Pack (15 HD Designs)",
    amountCents: 999,
    designsTotal: 15,
    retentionDays: PAID_ORDER_RETENTION_DAYS,
    productIdEnv: "WAFFO_PRODUCT_ID_START",
  },
  complete_1999: {
    planCode: "complete_1999",
    name: "TrueYard Complete Pack (40 HD Designs)",
    amountCents: 1999,
    designsTotal: 40,
    retentionDays: PAID_ORDER_RETENTION_DAYS,
    productIdEnv: "WAFFO_PRODUCT_ID_COMPLETE",
  },
};

export interface DecodedMerchantExternalId {
  checkoutId: string;
  planCode: PlanCode;
  userId: string;
  renderId: string | null;
}

export interface CreateWaffoCheckoutInput {
  planCode: PlanCode;
  orderMerchantExternalId: string;
  successUrl: string;
  customerEmail?: string;
  metadata?: Record<string, string>;
}

export interface CreateWaffoCheckoutResult {
  checkoutUrl: string;
  orderReference: string;
}

export interface CreateWaffoRefundInput {
  orderMerchantExternalId: string;
  reason: string;
  morOrderId?: string;
}

export interface CreateWaffoRefundResult {
  refundId: string;
  status: string;
}

export interface WaffoRequestDeps {
  fetchImpl?: typeof fetch;
  merchantId?: string;
  privateKeyPem?: string;
  productId?: string;
  apiBase?: string;
  refundPath?: string;
  nowSec?: number;
}

const SIGNATURE_HEADER_RE = /^t=(\d+),v1=([A-Za-z0-9+/=]+)$/;

/** 校验 planCode 是否属于合法的一次性套餐目录。 */
export function isValidPlanCode(value: unknown): value is PlanCode {
  return value === "start_999" || value === "complete_1999";
}

/** 将环境变量中的转义换行符 `\n` 归一化为真实 PEM 多行格式。 */
function normalizePem(pem: string): string {
  return pem.trim().replace(/\\n/g, "\n");
}

/** 将 PEM 密钥文本转为 DER 二进制 ArrayBuffer，供 WebCrypto 导入。 */
function pemToArrayBuffer(pem: string): ArrayBuffer {
  const normalized = normalizePem(pem);
  const base64Body = normalized
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, "")
    .replace(/-----END [A-Z0-9 ]+-----/g, "")
    .replace(/\s+/g, "");
  const bytes = Buffer.from(base64Body, "base64");
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/** 计算字符串的 SHA-256 摘要并编码为 Base64。 */
async function sha256Base64(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
  return Buffer.from(digest).toString("base64");
}

/**
 * 编码商户外部订单号，将 checkoutId、planCode、userId 及可选 renderId 绑定在其中，
 * 以便 Webhook 回调时即使未透传 metadata 也能无损还原归属信息。
 */
export function encodeOrderMerchantExternalId(input: {
  checkoutId: string;
  planCode: PlanCode;
  userId: string;
  renderId?: string | null;
}): string {
  const parts = ["ty", input.checkoutId, input.planCode, input.userId];
  if (input.renderId) {
    parts.push(input.renderId);
  }
  return parts.join(".");
}

/** 从商户外部订单号解码 checkoutId、planCode、userId 与可选 renderId。 */
export function decodeOrderMerchantExternalId(
  value: string | null | undefined
): DecodedMerchantExternalId | null {
  if (!value || typeof value !== "string") return null;
  const parts = value.split(".");
  if (parts.length !== 4 && parts.length !== 5) return null;
  const [prefix, checkoutId, planCode, userId, renderId] = parts;
  if (prefix !== "ty" || !checkoutId || !isValidPlanCode(planCode) || !userId) {
    return null;
  }
  return {
    checkoutId,
    planCode,
    userId,
    renderId: renderId || null,
  };
}

/**
 * 解析并加载 RSA 私钥（兼容 PKCS#8 PEM、PKCS#1 PEM、单行 \n 转义与裸 Base64）。
 */
function loadRsaPrivateKey(rawKey: string): KeyObject {
  const normalized = rawKey.trim().replace(/^["']|["']$/g, "").replace(/\\n/g, "\n");
  if (normalized.includes("-----BEGIN ")) {
    return createPrivateKey(normalized);
  }
  const cleanB64 = normalized.replace(/[^A-Za-z0-9+/=]/g, "");
  const wrapped = cleanB64.replace(/(.{64})/g, "$1\n").trim();
  try {
    return createPrivateKey(`-----BEGIN PRIVATE KEY-----\n${wrapped}\n-----END PRIVATE KEY-----`);
  } catch {
    return createPrivateKey(
      `-----BEGIN RSA PRIVATE KEY-----\n${wrapped}\n-----END RSA PRIVATE KEY-----`
    );
  }
}

/**
 * 生成 Waffo Pancake 出站 API 签名请求头（100% 复用 take_test 规范，同时兼容 PKCS#8 与 PKCS#1 私钥）：
 * 使用 RSASSA-PKCS1-v1_5 + SHA-256 签署：
 * `${METHOD}\n${path}\n${nowSec}\n${sha256Base64(body)}`
 */
export async function waffoSignHeaders(
  method: string,
  path: string,
  body: string,
  merchantId: string,
  privateKeyPem: string,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<Record<string, string>> {
  const bodyHash = await sha256Base64(body);
  const timestampStr = String(Math.floor(nowSec));
  const payload = `${method.toUpperCase()}\n${path}\n${timestampStr}\n${bodyHash}`;

  const keyObject = loadRsaPrivateKey(privateKeyPem);
  const signatureBuffer = cryptoSign("RSA-SHA256", Buffer.from(payload, "utf8"), keyObject);

  return {
    "content-type": "application/json",
    "x-merchant-id": merchantId,
    "x-timestamp": timestampStr,
    "x-signature": signatureBuffer.toString("base64"),
  };
}

/**
 * 校验 Waffo Pancake 入站 Webhook 签名：
 * 1. 校验 `X-Waffo-Signature` 格式 `^t=(\d+),v1=([A-Za-z0-9+/=]+)$`；
 * 2. 校验 5 分钟（5 * 60_000 ms）防重放时间窗口；
 * 3. 使用 RSASSA-PKCS1-v1_5 + SHA-256 验签 `${timestampMs}.${rawBody}`。
 */
export async function waffoVerifyWebhook(
  rawBody: string,
  signatureHeader: string | null | undefined,
  publicKeyPem: string,
  nowMs = Date.now()
): Promise<boolean> {
  if (!signatureHeader || !publicKeyPem?.trim()) {
    return false;
  }

  const match = SIGNATURE_HEADER_RE.exec(signatureHeader.trim());
  if (!match) {
    return false;
  }

  const [, timestampStr, signatureBase64] = match;
  const timestampMs = Number(timestampStr);
  if (!Number.isFinite(timestampMs)) {
    return false;
  }

  if (Math.abs(nowMs - timestampMs) > WAFFO_WEBHOOK_MAX_AGE_MS) {
    return false;
  }

  try {
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      "spki",
      pemToArrayBuffer(publicKeyPem),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );

    const sigBytes = Buffer.from(signatureBase64, "base64");
    const sigBuffer = sigBytes.buffer.slice(
      sigBytes.byteOffset,
      sigBytes.byteOffset + sigBytes.byteLength
    );
    const dataBytes = new TextEncoder().encode(`${timestampStr}.${rawBody}`);

    return await globalThis.crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      sigBuffer,
      dataBytes
    );
  } catch {
    return false;
  }
}

/**
 * 使用环境变量中的主公钥（及开启 WAFFO_ALLOW_TEST_MODE=true 时的测试公钥）验签 Webhook。
 */
export async function verifyWaffoWebhookWithEnvKeys(
  rawBody: string,
  signatureHeader: string | null | undefined,
  nowMs = Date.now()
): Promise<boolean> {
  const primaryKey = process.env.WAFFO_WEBHOOK_PUBLIC_KEY?.trim();
  if (primaryKey) {
    const ok = await waffoVerifyWebhook(rawBody, signatureHeader, primaryKey, nowMs);
    if (ok) return true;
  }

  const allowTestMode = process.env.WAFFO_ALLOW_TEST_MODE?.trim().toLowerCase() === "true";
  const testKey = process.env.WAFFO_WEBHOOK_PUBLIC_KEY_TEST?.trim();
  if (allowTestMode && testKey) {
    return waffoVerifyWebhook(rawBody, signatureHeader, testKey, nowMs);
  }

  return false;
}

/** 调用 Waffo Pancake 创建一次性托管结账会话，返回结账链接与订单引用号。 */
export async function createWaffoCheckoutSession(
  input: CreateWaffoCheckoutInput,
  deps: WaffoRequestDeps = {}
): Promise<CreateWaffoCheckoutResult> {
  const plan = PLAN_CATALOG[input.planCode];
  if (!plan) {
    throw new Error(`Unsupported planCode: ${String(input.planCode)}`);
  }

  const merchantId = deps.merchantId?.trim() || process.env.WAFFO_MERCHANT_ID?.trim();
  const privateKeyPem = deps.privateKeyPem?.trim() || process.env.WAFFO_PRIVATE_KEY?.trim();
  const productId = deps.productId?.trim() || process.env[plan.productIdEnv]?.trim();

  if (!merchantId || !privateKeyPem || !productId) {
    throw new Error(
      `Waffo checkout is not fully configured. Set WAFFO_MERCHANT_ID, WAFFO_PRIVATE_KEY, and ${plan.productIdEnv}.`
    );
  }

  const requestPayload: Record<string, unknown> = {
    productId,
    productType: "onetime",
    currency: "USD",
    orderMerchantExternalId: input.orderMerchantExternalId,
    successUrl: input.successUrl,
  };
  if (input.customerEmail?.trim()) {
    requestPayload.customerEmail = input.customerEmail.trim();
  }
  if (input.metadata && Object.keys(input.metadata).length > 0) {
    requestPayload.metadata = input.metadata;
  }

  const bodyStr = JSON.stringify(requestPayload);
  const headers = await waffoSignHeaders(
    "POST",
    WAFFO_CHECKOUT_PATH,
    bodyStr,
    merchantId,
    privateKeyPem,
    deps.nowSec
  );

  const apiBase = (deps.apiBase || WAFFO_API_BASE).replace(/\/+$/, "");
  const fetchFn = deps.fetchImpl ?? fetch;
  const response = await fetchFn(`${apiBase}${WAFFO_CHECKOUT_PATH}`, {
    method: "POST",
    headers,
    body: bodyStr,
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`Waffo checkout failed with HTTP ${response.status}: ${errText.slice(0, 200)}`);
  }

  const parsed = (await response.json()) as {
    checkoutUrl?: string;
    url?: string;
    orderReference?: string;
    orderId?: string;
    sessionId?: string;
    data?: {
      checkoutUrl?: string;
      url?: string;
      orderReference?: string;
      orderId?: string;
      sessionId?: string;
    };
  };

  const checkoutUrl =
    parsed.data?.checkoutUrl ||
    parsed.data?.url ||
    parsed.checkoutUrl ||
    parsed.url;
  if (!checkoutUrl) {
    throw new Error("Waffo checkout response did not include a checkoutUrl.");
  }

  const orderReference =
    parsed.data?.orderReference ||
    parsed.data?.orderId ||
    parsed.data?.sessionId ||
    parsed.orderReference ||
    parsed.orderId ||
    parsed.sessionId ||
    input.orderMerchantExternalId;

  return { checkoutUrl, orderReference };
}

/** 调用 Waffo Pancake Refund API 发起全额退款（14 天 0 消耗自动秒退）。 */
export async function createWaffoRefund(
  input: CreateWaffoRefundInput,
  deps: WaffoRequestDeps = {}
): Promise<CreateWaffoRefundResult> {
  const merchantId = deps.merchantId?.trim() || process.env.WAFFO_MERCHANT_ID?.trim();
  const privateKeyPem = deps.privateKeyPem?.trim() || process.env.WAFFO_PRIVATE_KEY?.trim();
  if (!merchantId || !privateKeyPem) {
    throw new Error("Waffo refund is not fully configured. Set WAFFO_MERCHANT_ID and WAFFO_PRIVATE_KEY.");
  }

  const refundPath =
    deps.refundPath?.trim() ||
    process.env.WAFFO_REFUND_PATH?.trim() ||
    WAFFO_DEFAULT_REFUND_PATH;

  const requestPayload: Record<string, unknown> = {
    orderMerchantExternalId: input.orderMerchantExternalId,
    reason: input.reason,
  };
  if (input.morOrderId?.trim()) {
    requestPayload.orderId = input.morOrderId.trim();
  }

  const bodyStr = JSON.stringify(requestPayload);
  const headers = await waffoSignHeaders(
    "POST",
    refundPath,
    bodyStr,
    merchantId,
    privateKeyPem,
    deps.nowSec
  );

  const apiBase = (deps.apiBase || WAFFO_API_BASE).replace(/\/+$/, "");
  const fetchFn = deps.fetchImpl ?? fetch;
  const response = await fetchFn(`${apiBase}${refundPath}`, {
    method: "POST",
    headers,
    body: bodyStr,
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`Waffo refund failed with HTTP ${response.status}: ${errText.slice(0, 200)}`);
  }

  const parsed = (await response.json().catch(() => ({}))) as {
    refundId?: string;
    id?: string;
    status?: string;
    data?: {
      refundId?: string;
      id?: string;
      status?: string;
    };
  };

  return {
    refundId:
      parsed.data?.refundId ||
      parsed.data?.id ||
      parsed.refundId ||
      parsed.id ||
      input.orderMerchantExternalId,
    status: parsed.data?.status || parsed.status || "refunded",
  };
}
