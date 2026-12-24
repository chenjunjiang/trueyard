import { timingSafeEqual } from "node:crypto";
import {
  buildSessionCookieHeader,
  createSessionToken,
  extractTrustedClientIp,
  hashClientKey,
  hashOtpCode,
  isValidEmailFormat,
  normalizeEmail,
} from "../../../../lib/auth.ts";
import { getSql } from "../../../../lib/db.ts";

/** 单个验证码最大允许错误尝试次数，达到即锁定。 */
const MAX_OTP_ATTEMPTS = 5;

/** 同一 IP + Email 在 1 小时内默认最多核销 OTP 次数（防滚动爆破）。 */
const DEFAULT_OTP_VERIFY_HOURLY_LIMIT = 20;

const SIX_DIGIT_RE = /^\d{6}$/;

const INVALID_OR_EXPIRED_ERROR = {
  code: "INVALID_OR_EXPIRED_CODE",
  message: "That code is invalid or expired. Tap Send Code for a new one.",
};

export interface OtpRecord {
  id: string;
  email: string;
  code_hash: string;
  expires_at: string | Date;
  attempts: number;
  consumed_at: string | Date | null;
}

export interface UpsertedUser {
  id: string;
  email: string;
  free_preview_used: boolean;
}

export interface OtpVerifyMeta {
  ip?: string;
}

export interface OtpVerifyDeps {
  checkVerifyRateLimit?: (keyHash: string, now: Date) => Promise<{ allowed: boolean }>;
  findLatestActiveOtp?: (normalizedEmail: string, now: Date) => Promise<OtpRecord | null>;
  incrementOtpAttempts?: (otpId: string) => Promise<number>;
  consumeOtp?: (otpId: string, now: Date) => Promise<boolean>;
  upsertUser?: (normalizedEmail: string) => Promise<UpsertedUser>;
  createSession?: (payload: { userId: string; email: string }) => string;
  buildCookie?: (token: string) => string;
  now?: () => Date;
}

export interface OtpVerifyResult {
  status: number;
  body:
    | { ok: true; freePreviewUsed: boolean }
    | { code: string; message: string };
  headers?: Record<string, string>;
}

/** 常量时间比较两个十六进制 SHA-256 哈希，防止时序侧信道泄露。 */
function hashesMatchTimingSafe(hashA: string, hashB: string): boolean {
  const bufA = Buffer.from(hashA, "utf8");
  const bufB = Buffer.from(hashB, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** 默认 IP + Email 1 小时核销限频实现：基于 abuse_guards 原子计数防滚动爆破。 */
async function defaultCheckAndRecordVerifyRateLimit(
  keyHash: string,
  now: Date
): Promise<{ allowed: boolean }> {
  const limit = Math.max(
    1,
    Number(process.env.OTP_VERIFY_HOURLY_LIMIT || DEFAULT_OTP_VERIFY_HOURLY_LIMIT)
  );
  const sql = getSql();
  const windowCutoffIso = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
  const nowIso = now.toISOString();

  const rows = await sql`
    INSERT INTO abuse_guards (key_hash, free_count, window_start)
    VALUES (${keyHash}, 1, ${nowIso}::timestamptz)
    ON CONFLICT (key_hash)
    DO UPDATE SET
      free_count = CASE
        WHEN abuse_guards.window_start < ${windowCutoffIso}::timestamptz THEN 1
        ELSE abuse_guards.free_count + 1
      END,
      window_start = CASE
        WHEN abuse_guards.window_start < ${windowCutoffIso}::timestamptz THEN ${nowIso}::timestamptz
        ELSE abuse_guards.window_start
      END
    RETURNING free_count
  `;

  const currentCount = rows.length ? Number(rows[0].free_count) : 1;
  return { allowed: currentCount <= limit };
}

/** 默认查询最新未核销且未过期的 OTP 记录。 */
async function defaultFindLatestActiveOtp(
  normalizedEmail: string,
  now: Date
): Promise<OtpRecord | null> {
  const sql = getSql();
  const rows = await sql`
    SELECT id, email, code_hash, expires_at, attempts, consumed_at
    FROM email_otps
    WHERE email = ${normalizedEmail}
      AND consumed_at IS NULL
      AND expires_at > ${now.toISOString()}::timestamptz
    ORDER BY created_at DESC
    LIMIT 1
  `;
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: String(r.id),
    email: String(r.email),
    code_hash: String(r.code_hash),
    expires_at: String(r.expires_at),
    attempts: Number(r.attempts),
    consumed_at: r.consumed_at ? String(r.consumed_at) : null,
  };
}

/** 默认递增 OTP 错误尝试次数。 */
async function defaultIncrementOtpAttempts(otpId: string): Promise<number> {
  const sql = getSql();
  const rows = await sql`
    UPDATE email_otps
    SET attempts = attempts + 1
    WHERE id = ${otpId}
    RETURNING attempts
  `;
  return rows.length ? Number(rows[0].attempts) : MAX_OTP_ATTEMPTS;
}

/** 默认原子核销 OTP（条件防重放与并发双核销）。 */
async function defaultConsumeOtp(otpId: string, now: Date): Promise<boolean> {
  const sql = getSql();
  const nowIso = now.toISOString();
  const rows = await sql`
    UPDATE email_otps
    SET consumed_at = ${nowIso}::timestamptz
    WHERE id = ${otpId}
      AND consumed_at IS NULL
      AND attempts < ${MAX_OTP_ATTEMPTS}
      AND expires_at > ${nowIso}::timestamptz
    RETURNING id
  `;
  return rows.length > 0;
}

/** 默认按归一化邮箱 upsert 用户记录，返回内部 ID 与免费预览消耗状态。 */
async function defaultUpsertUser(normalizedEmail: string): Promise<UpsertedUser> {
  const sql = getSql();
  const rows = await sql`
    INSERT INTO users (email)
    VALUES (${normalizedEmail})
    ON CONFLICT (email)
    DO UPDATE SET email = EXCLUDED.email
    RETURNING id, email, free_preview_used
  `;
  const r = rows[0];
  return {
    id: String(r.id),
    email: String(r.email),
    free_preview_used: Boolean(r.free_preview_used),
  };
}

/**
 * 处理 6 位邮箱 OTP 核销并签发 ty_session Cookie 的核心逻辑（可独立单测）。
 */
export async function handleOtpVerifyRequest(
  body: unknown,
  deps: OtpVerifyDeps = {},
  meta: OtpVerifyMeta = {}
): Promise<OtpVerifyResult> {
  if (!body || typeof body !== "object") {
    return { status: 401, body: INVALID_OR_EXPIRED_ERROR };
  }

  const { email, code } = body as {
    email?: unknown;
    code?: unknown;
  };

  if (
    typeof email !== "string" ||
    !isValidEmailFormat(email) ||
    typeof code !== "string" ||
    !SIX_DIGIT_RE.test(code.trim())
  ) {
    return { status: 401, body: INVALID_OR_EXPIRED_ERROR };
  }

  const normalizedEmail = normalizeEmail(email);
  const now = (deps.now ?? (() => new Date()))();

  if (deps.checkVerifyRateLimit) {
    const ip = meta.ip?.trim() || "unknown";
    const verifyKeyHash = hashClientKey(`otp_verify:${ip}:${normalizedEmail}`);
    const rateLimit = await deps.checkVerifyRateLimit(verifyKeyHash, now);
    if (!rateLimit.allowed) {
      return {
        status: 429,
        body: {
          code: "RATE_LIMITED",
          message: "Too many verification attempts. Please wait an hour and try again.",
        },
      };
    }
  }

  const findOtp = deps.findLatestActiveOtp ?? defaultFindLatestActiveOtp;
  const otp = await findOtp(normalizedEmail, now);
  if (!otp) {
    return { status: 401, body: INVALID_OR_EXPIRED_ERROR };
  }

  const expiresAtMs = new Date(otp.expires_at).getTime();
  if (otp.consumed_at !== null || !Number.isFinite(expiresAtMs) || expiresAtMs <= now.getTime()) {
    return { status: 401, body: INVALID_OR_EXPIRED_ERROR };
  }

  if (otp.attempts >= MAX_OTP_ATTEMPTS) {
    return { status: 401, body: INVALID_OR_EXPIRED_ERROR };
  }

  const expectedHash = hashOtpCode(code.trim());
  if (!hashesMatchTimingSafe(expectedHash, otp.code_hash)) {
    const incrementAttempts = deps.incrementOtpAttempts ?? defaultIncrementOtpAttempts;
    await incrementAttempts(otp.id);
    return { status: 401, body: INVALID_OR_EXPIRED_ERROR };
  }

  const consumeOtp = deps.consumeOtp ?? defaultConsumeOtp;
  const consumed = await consumeOtp(otp.id, now);
  if (!consumed) {
    return { status: 401, body: INVALID_OR_EXPIRED_ERROR };
  }

  const upsertUser = deps.upsertUser ?? defaultUpsertUser;
  const user = await upsertUser(normalizedEmail);

  const createSession = deps.createSession ?? createSessionToken;
  const token = createSession({ userId: user.id, email: user.email });

  const buildCookie = deps.buildCookie ?? buildSessionCookieHeader;
  const cookieHeader = buildCookie(token);

  return {
    status: 200,
    body: {
      ok: true,
      freePreviewUsed: Boolean(user.free_preview_used),
    },
    headers: {
      "Set-Cookie": cookieHeader,
    },
  };
}

/** POST /api/otp/verify：核销 6 位邮箱验证码并下发 HttpOnly ty_session Cookie。 */
export async function POST(req: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json(INVALID_OR_EXPIRED_ERROR, { status: 401 });
  }

  try {
    const result = await handleOtpVerifyRequest(
      body,
      { checkVerifyRateLimit: defaultCheckAndRecordVerifyRateLimit },
      { ip: extractTrustedClientIp(req) }
    );
    return Response.json(result.body, {
      status: result.status,
      headers: result.headers,
    });
  } catch {
    return Response.json(
      { code: "OTP_VERIFY_FAILED", message: "Unable to verify code right now. Please try again." },
      { status: 500 }
    );
  }
}
