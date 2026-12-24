import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";

/** 会话 Cookie 名称（全站统一 HttpOnly 鉴权 Cookie）。 */
export const SESSION_COOKIE_NAME = "ty_session";

/** 默认会话有效期：30 天（秒）。 */
export const DEFAULT_SESSION_TTL_SEC = 60 * 60 * 24 * 30;

/** 默认上传凭证有效期：1 小时（秒）。 */
export const DEFAULT_UPLOAD_TOKEN_TTL_SEC = 60 * 60;

/** 开发环境兜底签名密钥（生产环境必须通过 SESSION_SECRET 注入）。 */
const DEV_FALLBACK_SESSION_SECRET = "trueyard-dev-session-secret-do-not-use-in-prod";

/** 会话载荷结构，供所有 API Route 与服务端模块复用。 */
export interface SessionPayload {
  userId: string;
  email: string;
  exp: number;
}

/**
 * 一次性临时邮箱域名黑名单（60+ 常见临时邮箱服务商）。
 * 配合子域名后缀匹配，静默拦截临时邮箱防刷免费预览。
 */
const DISPOSABLE_EMAIL_DOMAINS = new Set<string>([
  "mailinator.com",
  "mailinator2.com",
  "mailin8r.com",
  "guerrillamail.com",
  "guerrillamail.net",
  "guerrillamail.org",
  "guerrillamail.biz",
  "guerrillamail.de",
  "guerrillamailblock.com",
  "sharklasers.com",
  "grr.la",
  "pokemail.net",
  "spam4.me",
  "10minutemail.com",
  "10minutemail.net",
  "10minutemail.org",
  "tempmail.com",
  "temp-mail.org",
  "temp-mail.io",
  "tempmailo.com",
  "tempmailaddress.com",
  "tempail.com",
  "tempr.email",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
  "trashmail.com",
  "trashmail.net",
  "trashmail.org",
  "trashmail.de",
  "trashmail.me",
  "throwaway.email",
  "throwawaymail.com",
  "dispostable.com",
  "fakeinbox.com",
  "maildrop.cc",
  "getnada.com",
  "nada.email",
  "nada.ltd",
  "mailnesia.com",
  "mohmal.com",
  "mintemail.com",
  "mytemp.email",
  "emailondeck.com",
  "mailcatch.com",
  "mailexpire.com",
  "burnermail.io",
  "discard.email",
  "dropmail.me",
  "inboxbear.com",
  "getairmail.com",
  "mail-temporaire.fr",
  "harakirimail.com",
  "incognitomail.org",
  "jetable.org",
  "meltmail.com",
  "moakt.com",
  "spamgourmet.com",
  "spambox.us",
  "wegwerfmail.de",
  "0-mail.com",
  "33mail.com",
  "anonbox.net",
  "binkmail.com",
  "bobmail.info",
  "devnullmail.com",
  "dodgeit.com",
  "e4ward.com",
  "filzmail.com",
  "inboxalias.com",
  "instant-mail.de",
  "mailsac.com",
  "mailnull.com",
  "mailmetrash.com",
  "noclickemail.com",
  "nowmymail.com",
  "proxymail.eu",
  "safetymail.info",
  "selfdestructingmail.com",
  "spambog.com",
  "spamfree24.org",
  "teleworm.us",
  "veryrealemail.com",
  "zippymail.info",
]);

const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * 归一化邮箱地址：
 * 1. 去除首尾空白并转小写；
 * 2. 若域名为 gmail.com 或 googlemail.com，移除本地部分 `+` 及其后的别名、移除所有 `.`，域名统一为 `gmail.com`。
 */
export function normalizeEmail(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const atIdx = trimmed.lastIndexOf("@");
  if (atIdx <= 0 || atIdx === trimmed.length - 1) {
    return trimmed;
  }

  let localPart = trimmed.slice(0, atIdx);
  let domain = trimmed.slice(atIdx + 1);

  if (domain === "gmail.com" || domain === "googlemail.com") {
    const plusIdx = localPart.indexOf("+");
    if (plusIdx !== -1) {
      localPart = localPart.slice(0, plusIdx);
    }
    localPart = localPart.replace(/\./g, "");
    domain = "gmail.com";
  }

  return `${localPart}@${domain}`;
}

/** 校验邮箱基础语法是否合法。 */
export function isValidEmailFormat(email: string): boolean {
  if (typeof email !== "string") return false;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  if (!BASIC_EMAIL_RE.test(trimmed)) return false;

  const atIdx = trimmed.lastIndexOf("@");
  const localPart = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);

  if (!localPart || localPart.length > 64) return false;
  if (localPart.startsWith(".") || localPart.endsWith(".") || localPart.includes("..")) {
    return false;
  }
  if (domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) {
    return false;
  }
  return true;
}

/** 判断邮箱是否属于一次性临时邮箱域名（支持子域名级联匹配）。 */
export function isDisposableEmail(email: string): boolean {
  if (typeof email !== "string") return false;
  const trimmed = email.trim().toLowerCase();
  const atIdx = trimmed.lastIndexOf("@");
  if (atIdx <= 0 || atIdx === trimmed.length - 1) {
    return false;
  }
  const domain = trimmed.slice(atIdx + 1);
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
    return true;
  }

  // 检查父域名（如 sub.mailinator.com -> mailinator.com）
  const parts = domain.split(".");
  for (let i = 1; i < parts.length - 1; i++) {
    const parentDomain = parts.slice(i).join(".");
    if (DISPOSABLE_EMAIL_DOMAINS.has(parentDomain)) {
      return true;
    }
  }
  return false;
}

/** 对 6 位 OTP 验证码做 SHA-256 哈希，数据库绝不明文存储验证码。 */
export function hashOtpCode(code: string): string {
  return createHash("sha256").update(code.trim()).digest("hex");
}

/**
 * 从可信反代头提取客户端真实 IP：
 * 优先读取 Vercel 平台写入的 x-vercel-forwarded-for（取最右端 IP），
 * 其次 x-real-ip，最后 x-forwarded-for（取最右端 IP）。
 * 严禁信任客户端可任意伪造的 cf-connecting-ip 或 x-forwarded-for 最左端。
 */
export function extractTrustedClientIp(req: Request): string {
  const vercelXff = req.headers.get("x-vercel-forwarded-for");
  if (vercelXff) {
    const parts = vercelXff
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }

  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp;
  }

  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }

  return "unknown";
}

/** 对客户端 IP 或设备指纹键做 SHA-256 哈希，供 abuse_guards 限流表使用。 */
export function hashClientKey(input: string): string {
  return createHash("sha256").update(input.trim()).digest("hex");
}

/** 使用密码学安全随机数生成 6 位数字验证码（100000 - 999999）。 */
export function generateSixDigitOtp(): string {
  return String(randomInt(100000, 1000000));
}

/** 读取 Session HMAC 签名密钥（生产环境缺失时快速失败）。 */
function getSessionSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured) {
    return configured;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("SESSION_SECRET is required in production.");
  }
  return DEV_FALLBACK_SESSION_SECRET;
}

/** 使用 HMAC-SHA256 签发无状态 Session Token（base64url(payload).base64url(sig)）。 */
export function createSessionToken(
  payload: { userId: string; email: string },
  ttlSec = DEFAULT_SESSION_TTL_SEC
): string {
  const safeTtl = Number.isFinite(ttlSec) && ttlSec > 0 ? Math.floor(ttlSec) : DEFAULT_SESSION_TTL_SEC;
  const sessionPayload: SessionPayload = {
    userId: payload.userId,
    email: normalizeEmail(payload.email),
    exp: Math.floor(Date.now() / 1000) + safeTtl,
  };
  const encodedPayload = Buffer.from(JSON.stringify(sessionPayload), "utf8").toString("base64url");
  const signature = createHmac("sha256", getSessionSecret())
    .update(encodedPayload)
    .digest("base64url");
  return `${encodedPayload}.${signature}`;
}

/** 校验 Session Token 签名与过期时间（使用 timingSafeEqual 防时序攻击）。 */
export function verifySessionToken(token: string | undefined | null): SessionPayload | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;

  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return null;

  try {
    const expectedSigBuf = createHmac("sha256", getSessionSecret())
      .update(encodedPayload)
      .digest();
    const providedSigBuf = Buffer.from(providedSig, "base64url");

    if (expectedSigBuf.length !== providedSigBuf.length) {
      return null;
    }
    if (!timingSafeEqual(expectedSigBuf, providedSigBuf)) {
      return null;
    }

    const decoded = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8")
    ) as Partial<SessionPayload>;

    if (
      typeof decoded.userId !== "string" ||
      !decoded.userId ||
      typeof decoded.email !== "string" ||
      !decoded.email ||
      typeof decoded.exp !== "number" ||
      !Number.isFinite(decoded.exp)
    ) {
      return null;
    }

    if (decoded.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }

    return {
      userId: decoded.userId,
      email: decoded.email,
      exp: decoded.exp,
    };
  } catch {
    return null;
  }
}

/** 从请求头 Cookie 中提取并验证 ty_session 会话。 */
export function getSessionFromRequest(req: Request): SessionPayload | null {
  const cookieHeader = req.headers.get("cookie");
  if (!cookieHeader) return null;

  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const eqIdx = pair.indexOf("=");
    if (eqIdx === -1) continue;
    const name = pair.slice(0, eqIdx).trim();
    if (name !== SESSION_COOKIE_NAME) continue;

    const rawValue = pair.slice(eqIdx + 1).trim();
    if (!rawValue) return null;
    try {
      return verifySessionToken(decodeURIComponent(rawValue));
    } catch {
      return verifySessionToken(rawValue);
    }
  }
  return null;
}

/** 构造 Set-Cookie 响应头（HttpOnly, Path=/, SameSite=Lax，生产环境强制 Secure）。 */
export function buildSessionCookieHeader(
  token: string,
  maxAgeSec = DEFAULT_SESSION_TTL_SEC
): string {
  const safeMaxAge = Math.max(0, Math.floor(maxAgeSec));
  const attributes = [
    `${SESSION_COOKIE_NAME}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${safeMaxAge}`,
  ];
  if (process.env.NODE_ENV === "production") {
    attributes.push("Secure");
  }
  return attributes.join("; ");
}

/**
 * 签发绑定 sourceKey 与过期时间的 HMAC-SHA256 上传凭证，
 * 防止攻击者伪造他人 R2 key 提交给 /api/renders。
 */
export function createUploadToken(
  sourceKey: string,
  ttlSec = DEFAULT_UPLOAD_TOKEN_TTL_SEC
): string {
  const safeTtl =
    Number.isFinite(ttlSec) && ttlSec > 0 ? Math.floor(ttlSec) : DEFAULT_UPLOAD_TOKEN_TTL_SEC;
  const payload = {
    sourceKey,
    exp: Math.floor(Date.now() / 1000) + safeTtl,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = createHmac("sha256", getSessionSecret())
    .update(`upload:${encodedPayload}`)
    .digest("base64url");
  return `${encodedPayload}.${signature}`;
}

/** 校验上传凭证是否由服务端签发、与 sourceKey 精确绑定且未过期。 */
export function verifyUploadToken(
  sourceKey: string,
  token: string | undefined | null
): boolean {
  if (!sourceKey || !token || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;

  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return false;

  try {
    const expectedSigBuf = createHmac("sha256", getSessionSecret())
      .update(`upload:${encodedPayload}`)
      .digest();
    const providedSigBuf = Buffer.from(providedSig, "base64url");

    if (expectedSigBuf.length !== providedSigBuf.length) {
      return false;
    }
    if (!timingSafeEqual(expectedSigBuf, providedSigBuf)) {
      return false;
    }

    const decoded = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8")
    ) as { sourceKey?: unknown; exp?: unknown };

    if (
      typeof decoded.sourceKey !== "string" ||
      decoded.sourceKey !== sourceKey ||
      typeof decoded.exp !== "number" ||
      !Number.isFinite(decoded.exp)
    ) {
      return false;
    }

    return decoded.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

/**
 * 校验 Cloudflare Turnstile 令牌：
 * - 配置了 TURNSTILE_SECRET_KEY 时强制调用 Cloudflare siteverify 接口验证；
 * - 未配置时优雅降级放行，由 IP/邮箱限流兜底。
 */
export async function verifyTurnstileToken(
  token: string | undefined,
  remoteIp?: string
): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) {
    return true;
  }
  const cleanToken = token?.trim();
  if (!cleanToken) {
    return false;
  }

  try {
    const formData = new URLSearchParams();
    formData.set("secret", secret);
    formData.set("response", cleanToken);
    if (remoteIp?.trim()) {
      formData.set("remoteip", remoteIp.trim());
    }

    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: formData.toString(),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return false;
    }
    const data = (await res.json()) as { success?: boolean };
    return Boolean(data?.success);
  } catch {
    return false;
  }
}
