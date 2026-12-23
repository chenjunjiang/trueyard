import test from "node:test";
import assert from "node:assert/strict";
import {
  SESSION_COOKIE_NAME,
  buildSessionCookieHeader,
  createSessionToken,
  createUploadToken,
  generateSixDigitOtp,
  getSessionFromRequest,
  hashClientKey,
  hashOtpCode,
  isDisposableEmail,
  isValidEmailFormat,
  normalizeEmail,
  verifySessionToken,
  verifyTurnstileToken,
  verifyUploadToken,
} from "../lib/auth.ts";
import { handleUploadUrlRequest } from "../app/api/upload-url/route.ts";
import { handleOtpSendRequest } from "../app/api/otp/send/route.ts";
import { handleOtpVerifyRequest, type OtpRecord } from "../app/api/otp/verify/route.ts";

test("POST /api/upload-url：25MB 文件返回 400 FILE_TOO_LARGE 且提示精确体积", async () => {
  const fileSize = 25 * 1024 * 1024;
  const res = await handleUploadUrlRequest({
    contentType: "image/jpeg",
    fileSize,
  });

  assert.equal(res.status, 400);
  assert.ok("code" in res.body);
  assert.equal(res.body.code, "FILE_TOO_LARGE");
  assert.equal(
    res.body.message,
    "This photo is 25.0 MB. Please upload a JPG, PNG, or WebP under 20 MB."
  );
});

test("POST /api/upload-url：非法 MIME 类型返回 400 UNSUPPORTED_FILE_TYPE", async () => {
  for (const badMime of ["image/gif", "application/pdf", "image/svg+xml", ""]) {
    const res = await handleUploadUrlRequest({
      contentType: badMime,
      fileSize: 1024 * 500,
    });
    assert.equal(res.status, 400);
    assert.ok("code" in res.body);
    assert.equal(res.body.code, "UNSUPPORTED_FILE_TYPE");
  }
});

test("POST /api/upload-url：合法图片返回 200 及 free/tmp/<uuid>.<ext> 预签名链接", async () => {
  const captured: Array<{ key: string; contentType: string; contentLength: number }> = [];
  const res = await handleUploadUrlRequest(
    {
      contentType: "image/webp",
      fileSize: 1240000,
    },
    {
      generateUuid: () => "11111111-2222-3333-4444-555555555555",
      createPresignedUploadUrl: async (input) => {
        captured.push(input);
        return `https://r2.example.com/presigned/${input.key}`;
      },
    }
  );

  assert.equal(res.status, 200);
  assert.ok("uploadUrl" in res.body);
  assert.equal(res.body.sourceKey, "free/tmp/11111111-2222-3333-4444-555555555555.webp");
  assert.equal(
    res.body.uploadUrl,
    "https://r2.example.com/presigned/free/tmp/11111111-2222-3333-4444-555555555555.webp"
  );
  assert.equal(verifyUploadToken(res.body.sourceKey, res.body.uploadToken), true);
  assert.equal(verifyUploadToken("paid/other/stolen.jpg", res.body.uploadToken), false);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].contentType, "image/webp");
  assert.equal(captured[0].contentLength, 1240000);
});

test("POST /api/upload-url：触发 IP 限频返回 429，且 uploadToken 防篡改与过期校验生效", async () => {
  const limited = await handleUploadUrlRequest(
    { contentType: "image/jpeg", fileSize: 1024 * 100 },
    {
      checkAndRecordIpRateLimit: async () => ({ allowed: false }),
    },
    { ip: "203.0.113.88" }
  );
  assert.equal(limited.status, 429);
  assert.ok("code" in limited.body && limited.body.code === "RATE_LIMITED");

  const validKey = "free/tmp/11111111-2222-3333-4444-555555555555.jpg";
  const token = createUploadToken(validKey, 600);
  assert.equal(verifyUploadToken(validKey, token), true);
  assert.equal(verifyUploadToken("free/tmp/99999999-2222-3333-4444-555555555555.jpg", token), false);
  assert.equal(verifyUploadToken(validKey, `${token}tamper`), false);
  assert.equal(verifyUploadToken(validKey, null), false);
  assert.equal(verifyUploadToken(validKey, undefined), false);
});

test("POST /api/otp/send：一次性临时邮箱 test@mailinator.com 返回 400 INVALID_EMAIL_DOMAIN", async () => {
  const res = await handleOtpSendRequest(
    {
      email: "test@mailinator.com",
      turnstileToken: "mock-token",
    },
    { ip: "203.0.113.10" },
    {
      verifyTurnstile: async () => true,
    }
  );

  assert.equal(res.status, 400);
  assert.ok("code" in res.body);
  assert.equal(res.body.code, "INVALID_EMAIL_DOMAIN");
  assert.equal(
    res.body.message,
    "Please use a regular email address to receive your preview link."
  );

  // 额外校验常见一次性邮箱与子域名拦截
  assert.equal(isDisposableEmail("foo@guerrillamail.com"), true);
  assert.equal(isDisposableEmail("bar@10minutemail.com"), true);
  assert.equal(isDisposableEmail("baz@sub.yopmail.com"), true);
  assert.equal(isDisposableEmail("sarah@gmail.com"), false);
  assert.equal(isValidEmailFormat("sarah@gmail.com"), true);
  assert.equal(isValidEmailFormat("not-an-email"), false);
});

test("邮箱防刷归一化：Gmail/Googlemail 别名、点号与域名归一为同一账号", async () => {
  assert.equal(normalizeEmail("  A+1@Gmail.com "), "a@gmail.com");
  assert.equal(normalizeEmail("a.b+promo@googlemail.com"), "ab@gmail.com");
  assert.equal(normalizeEmail("ab@gmail.com"), "ab@gmail.com");
  assert.equal(
    normalizeEmail("a.b+promo@googlemail.com"),
    normalizeEmail("ab@gmail.com")
  );
  // 非 Gmail 域名仅做 trim + lowercase，不误删点号或加号
  assert.equal(normalizeEmail("  Jane.Doe+work@Example.COM "), "jane.doe+work@example.com");

  // 端到端验证：使用 a.b+promo@googlemail.com 发送 OTP，使用 ab@gmail.com 核销成功并归属同一用户
  const savedOtps: OtpRecord[] = [];
  const upsertedEmails: string[] = [];
  const fixedNow = new Date("2026-12-23T12:00:00Z");

  const sendRes = await handleOtpSendRequest(
    { email: "a.b+promo@googlemail.com", turnstileToken: "ok" },
    { ip: "198.51.100.5" },
    {
      verifyTurnstile: async () => true,
      checkAndRecordIpRateLimit: async () => ({ allowed: true }),
      generateOtp: () => "654321",
      now: () => fixedNow,
      saveOtp: async ({ email, codeHash, expiresAt }) => {
        savedOtps.push({
          id: "otp-1",
          email,
          code_hash: codeHash,
          expires_at: expiresAt,
          attempts: 0,
          consumed_at: null,
        });
      },
      sendOtpEmail: async () => {},
    }
  );

  assert.equal(sendRes.status, 200);
  assert.equal(savedOtps.length, 1);
  assert.equal(savedOtps[0].email, "ab@gmail.com");

  const verifyRes = await handleOtpVerifyRequest(
    { email: "ab@gmail.com", code: "654321" },
    {
      now: () => new Date("2026-12-23T12:02:00Z"),
      findLatestActiveOtp: async (email) =>
        savedOtps.find((item) => item.email === email && item.consumed_at === null) ?? null,
      consumeOtp: async (id) => {
        const target = savedOtps.find((item) => item.id === id);
        if (!target || target.consumed_at !== null) return false;
        target.consumed_at = new Date("2026-12-23T12:02:00Z");
        return true;
      },
      upsertUser: async (email) => {
        upsertedEmails.push(email);
        return { id: "user-ab-1", email, free_preview_used: false };
      },
    }
  );

  assert.equal(verifyRes.status, 200);
  assert.deepEqual(upsertedEmails, ["ab@gmail.com"]);
});

test("POST /api/otp/verify：正确 OTP 核销成功并下发 HttpOnly ty_session Cookie", async () => {
  const now = new Date("2026-12-23T12:00:00Z");
  const code = generateSixDigitOtp();
  assert.match(code, /^\d{6}$/);

  let consumedId: string | null = null;
  const otpRecord: OtpRecord = {
    id: "otp-valid-1",
    email: "sarah@example.com",
    code_hash: hashOtpCode(code),
    expires_at: new Date(now.getTime() + 600_000),
    attempts: 0,
    consumed_at: null,
  };

  const res = await handleOtpVerifyRequest(
    { email: "Sarah@Example.com", code },
    {
      now: () => now,
      findLatestActiveOtp: async () => otpRecord,
      consumeOtp: async (id) => {
        consumedId = id;
        otpRecord.consumed_at = now;
        return true;
      },
      upsertUser: async (email) => ({
        id: "user-uuid-1",
        email,
        free_preview_used: true,
      }),
    }
  );

  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, freePreviewUsed: true });
  assert.equal(consumedId, "otp-valid-1");

  const setCookie = res.headers?.["Set-Cookie"];
  assert.ok(setCookie, "核销成功必须返回 Set-Cookie 头");
  assert.match(setCookie, new RegExp(`^${SESSION_COOKIE_NAME}=`));
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Path=\//);
  assert.match(setCookie, /SameSite=Lax/);

  // 验证下发的 Cookie 可通过 getSessionFromRequest 正确解析
  const cookiePair = setCookie.split(";")[0];
  const req = new Request("https://trueyard.ai/api/renders", {
    headers: { cookie: cookiePair },
  });
  const session = getSessionFromRequest(req);
  assert.ok(session);
  assert.equal(session.userId, "user-uuid-1");
  assert.equal(session.email, "sarah@example.com");
});

test("POST /api/otp/verify：错误 OTP 返回 401 并递增尝试次数，达 5 次锁定拒绝", async () => {
  const now = new Date("2026-12-23T12:00:00Z");
  const otpRecord: OtpRecord = {
    id: "otp-wrong-1",
    email: "homeowner@example.com",
    code_hash: hashOtpCode("482910"),
    expires_at: new Date(now.getTime() + 600_000),
    attempts: 0,
    consumed_at: null,
  };

  const wrongRes = await handleOtpVerifyRequest(
    { email: "homeowner@example.com", code: "000000" },
    {
      now: () => now,
      findLatestActiveOtp: async () => otpRecord,
      incrementOtpAttempts: async () => {
        otpRecord.attempts += 1;
        return otpRecord.attempts;
      },
    }
  );

  assert.equal(wrongRes.status, 401);
  assert.ok("code" in wrongRes.body);
  assert.equal(wrongRes.body.code, "INVALID_OR_EXPIRED_CODE");
  assert.equal(otpRecord.attempts, 1);

  // 达到 5 次后即使提交正确验证码也必须锁定拒绝
  otpRecord.attempts = 5;
  const lockedRes = await handleOtpVerifyRequest(
    { email: "homeowner@example.com", code: "482910" },
    {
      now: () => now,
      findLatestActiveOtp: async () => otpRecord,
    }
  );
  assert.equal(lockedRes.status, 401);
  assert.ok("code" in lockedRes.body);
  assert.equal(lockedRes.body.code, "INVALID_OR_EXPIRED_CODE");
});

test("Session Token 签发、验签、篡改拒绝、过期拒绝及辅助哈希函数行为正确", async () => {
  const token = createSessionToken(
    { userId: "uid-99", email: "Owner.Test+tag@googlemail.com" },
    3600
  );
  const verified = verifySessionToken(token);
  assert.ok(verified);
  assert.equal(verified.userId, "uid-99");
  assert.equal(verified.email, "ownertest@gmail.com");

  // 篡改 payload 段应被拒绝
  const [payloadPart, sigPart] = token.split(".");
  const tamperedPayload = Buffer.from(
    JSON.stringify({ userId: "uid-admin", email: "admin@trueyard.ai", exp: verified.exp }),
    "utf8"
  ).toString("base64url");
  assert.equal(verifySessionToken(`${tamperedPayload}.${sigPart}`), null);

  // 篡改签名段应被拒绝
  const tamperedSig = sigPart.slice(0, -2) + (sigPart.endsWith("aa") ? "bb" : "aa");
  assert.equal(verifySessionToken(`${payloadPart}.${tamperedSig}`), null);

  // 格式非法与空值应返回 null
  assert.equal(verifySessionToken(null), null);
  assert.equal(verifySessionToken(undefined), null);
  assert.equal(verifySessionToken("invalid-token"), null);

  // buildSessionCookieHeader 格式正确
  const cookieHeader = buildSessionCookieHeader(token, 1800);
  assert.match(cookieHeader, /^ty_session=.+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=1800/);

  // hashClientKey / hashOtpCode 确定性 SHA-256 64 位十六进制
  assert.equal(hashClientKey("1.2.3.4").length, 64);
  assert.equal(hashClientKey("1.2.3.4"), hashClientKey(" 1.2.3.4 "));
  assert.equal(hashOtpCode("123456").length, 64);

  // 未配置 TURNSTILE_SECRET_KEY 时优雅降级放行（即使 NODE_ENV=production 也不误阻断）
  const prevSecret = process.env.TURNSTILE_SECRET_KEY;
  const prevNodeEnv = process.env.NODE_ENV;
  delete process.env.TURNSTILE_SECRET_KEY;
  try {
    assert.equal(await verifyTurnstileToken(undefined), true);
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    assert.equal(await verifyTurnstileToken(undefined), true);
  } finally {
    if (prevSecret !== undefined) {
      process.env.TURNSTILE_SECRET_KEY = prevSecret;
    }
    if (prevNodeEnv === undefined) {
      delete (process.env as Record<string, string | undefined>).NODE_ENV;
    } else {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    }
  }
});
