import { Resend } from "resend";
import {
  generateSixDigitOtp,
  hashClientKey,
  hashOtpCode,
  isDisposableEmail,
  isValidEmailFormat,
  normalizeEmail,
  verifyTurnstileToken,
} from "../../../../lib/auth.ts";
import { getSql } from "../../../../lib/db.ts";

/** OTP 验证码有效期：10 分钟（600 秒）。 */
const OTP_EXPIRES_IN_SEC = 600;

/** 单个 IP 在 24 小时内默认最多请求发送 OTP 的次数。 */
const DEFAULT_IP_DAILY_OTP_LIMIT = 10;

export interface OtpSendMeta {
  ip?: string;
}

export interface OtpSendDeps {
  verifyTurnstile?: (token: string | undefined, remoteIp?: string) => Promise<boolean>;
  checkAndRecordIpRateLimit?: (keyHash: string, now: Date) => Promise<{ allowed: boolean }>;
  saveOtp?: (input: { email: string; codeHash: string; expiresAt: Date }) => Promise<void>;
  sendOtpEmail?: (input: { to: string; code: string; expiresInSec: number }) => Promise<void>;
  generateOtp?: () => string;
  now?: () => Date;
}

export interface OtpSendResult {
  status: number;
  body:
    | { ok: true; expiresInSec: number }
    | { code: string; message: string };
}

/** 默认 IP 24h 限频实现：基于 abuse_guards 原子计数与 24h 窗口滚动重置。 */
async function defaultCheckAndRecordIpRateLimit(
  keyHash: string,
  now: Date
): Promise<{ allowed: boolean }> {
  const limit = Math.max(
    1,
    Number(process.env.OTP_IP_DAILY_LIMIT || DEFAULT_IP_DAILY_OTP_LIMIT)
  );
  const sql = getSql();
  const windowCutoffIso = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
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

/** 默认写库实现：将 OTP 哈希与 10 分钟过期时间写入 email_otps。 */
async function defaultSaveOtp(input: {
  email: string;
  codeHash: string;
  expiresAt: Date;
}): Promise<void> {
  const sql = getSql();
  await sql`
    INSERT INTO email_otps (email, code_hash, expires_at)
    VALUES (${input.email}, ${input.codeHash}, ${input.expiresAt.toISOString()}::timestamptz)
  `;
}

/** 默认发信实现：通过 Resend 发送 6 位数字验证码邮件。 */
async function defaultSendOtpEmail(input: {
  to: string;
  code: string;
  expiresInSec: number;
}): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("RESEND_API_KEY is not configured.");
    }
    return;
  }

  const from = process.env.RESEND_FROM_EMAIL?.trim() || "TrueYard <noreply@trueyardai.com>";
  const resend = new Resend(apiKey);
  const minutes = Math.round(input.expiresInSec / 60);

  const { error } = await resend.emails.send({
    from,
    to: input.to,
    subject: `${input.code} is your TrueYard verification code`,
    text: `Your TrueYard verification code is ${input.code}. It expires in ${minutes} minutes.`,
    html: `<p>Your TrueYard verification code is:</p><p style="font-size:28px;font-weight:700;letter-spacing:6px;">${input.code}</p><p>This code expires in ${minutes} minutes. If you didn't request this, you can safely ignore this email.</p>`,
  });

  if (error) {
    throw new Error(`Resend failed: ${error.message}`);
  }
}

/** 从请求头中提取客户端真实 IP（兼容 Vercel / Cloudflare 代理头）。 */
function extractClientIp(req: Request): string {
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

/**
 * 处理发送 6 位邮箱 OTP 验证码的核心逻辑（可独立单测）。
 * 流程：校验 Turnstile -> 校验邮箱格式 -> 拦截一次性邮箱 -> 归一化邮箱 -> IP 24h 限频 -> 落库哈希 -> Resend 发信。
 */
export async function handleOtpSendRequest(
  body: unknown,
  meta: OtpSendMeta = {},
  deps: OtpSendDeps = {}
): Promise<OtpSendResult> {
  if (!body || typeof body !== "object") {
    return {
      status: 400,
      body: {
        code: "INVALID_REQUEST",
        message: "Please provide a valid email address.",
      },
    };
  }

  const { email, turnstileToken } = body as {
    email?: unknown;
    turnstileToken?: unknown;
  };

  const verifyTurnstile = deps.verifyTurnstile ?? verifyTurnstileToken;
  const turnstileOk = await verifyTurnstile(
    typeof turnstileToken === "string" ? turnstileToken : undefined,
    meta.ip
  );
  if (!turnstileOk) {
    return {
      status: 400,
      body: {
        code: "TURNSTILE_FAILED",
        message: "Security check failed. Please refresh and try again.",
      },
    };
  }

  if (typeof email !== "string" || !isValidEmailFormat(email)) {
    return {
      status: 400,
      body: {
        code: "INVALID_EMAIL",
        message: "Please enter a valid email address.",
      },
    };
  }

  if (isDisposableEmail(email)) {
    return {
      status: 400,
      body: {
        code: "INVALID_EMAIL_DOMAIN",
        message: "Please use a regular email address to receive your preview link.",
      },
    };
  }

  const normalizedEmail = normalizeEmail(email);
  const now = (deps.now ?? (() => new Date()))();

  const ipKeyHash = hashClientKey(`otp_ip:${meta.ip?.trim() || "unknown"}`);
  const checkRateLimit = deps.checkAndRecordIpRateLimit ?? defaultCheckAndRecordIpRateLimit;
  const rateLimit = await checkRateLimit(ipKeyHash, now);
  if (!rateLimit.allowed) {
    return {
      status: 429,
      body: {
        code: "RATE_LIMITED",
        message: "Too many code requests. Please try again later.",
      },
    };
  }

  const code = (deps.generateOtp ?? generateSixDigitOtp)();
  const codeHash = hashOtpCode(code);
  const expiresAt = new Date(now.getTime() + OTP_EXPIRES_IN_SEC * 1000);

  const saveOtp = deps.saveOtp ?? defaultSaveOtp;
  await saveOtp({
    email: normalizedEmail,
    codeHash,
    expiresAt,
  });

  const sendOtpEmail = deps.sendOtpEmail ?? defaultSendOtpEmail;
  await sendOtpEmail({
    to: email.trim(),
    code,
    expiresInSec: OTP_EXPIRES_IN_SEC,
  });

  return {
    status: 200,
    body: {
      ok: true,
      expiresInSec: OTP_EXPIRES_IN_SEC,
    },
  };
}

/** POST /api/otp/send：校验防刷并发送 6 位邮箱登录验证码。 */
export async function POST(req: Request): Promise<Response> {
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
    const result = await handleOtpSendRequest(body, { ip: extractClientIp(req) });
    return Response.json(result.body, { status: result.status });
  } catch {
    return Response.json(
      { code: "OTP_SEND_FAILED", message: "Unable to send verification code right now. Please try again." },
      { status: 500 }
    );
  }
}
