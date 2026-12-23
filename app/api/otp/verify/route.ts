import { timingSafeEqual } from "node:crypto";
import {
  buildSessionCookieHeader,
  createSessionToken,
  hashOtpCode,
  isValidEmailFormat,
  normalizeEmail,
} from "../../../../lib/auth.ts";
import { getSql } from "../../../../lib/db.ts";

/** 单个验证码最大允许错误尝试次数，达到即锁定。 */
const MAX_OTP_ATTEMPTS = 5;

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

export interface OtpVerifyDeps {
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
  deps: OtpVerifyDeps = {}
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
    const result = await handleOtpVerifyRequest(body);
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
