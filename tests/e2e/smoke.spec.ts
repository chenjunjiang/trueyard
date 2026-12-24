import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { handleUploadUrlRequest } from "../../app/api/upload-url/route.ts";
import { handleOtpSendRequest } from "../../app/api/otp/send/route.ts";
import { handleOtpVerifyRequest } from "../../app/api/otp/verify/route.ts";
import { handleCreateRender } from "../../app/api/renders/route.ts";
import { processRenderJob } from "../../app/api/renders/worker/route.ts";
import { handleGetRender } from "../../app/api/renders/[id]/route.ts";
import { handleCheckoutRequest } from "../../app/api/checkout/route.ts";
import { handleWaffoWebhook, type InsertedOrderRecord } from "../../app/api/webhooks/waffo/route.ts";
import { handleDeleteAccountRequest } from "../../app/api/projects/delete/route.ts";
import {
  renderPlantGuidePdfBuffer,
  NON_CONSTRUCTION_DISCLAIMER,
} from "../../app/api/pdf/[renderId]/route.ts";
import {
  filterPlantsForZone,
  isValidUsdaZone,
  lookupUsdaZoneByZip,
} from "../../lib/usda/filter.ts";
import { verifySessionToken } from "../../lib/auth.ts";
import { createWatermarkedPreview, stripExifMetadata } from "../../lib/r2.ts";
import { waffoVerifyWebhook } from "../../lib/waffo.ts";
import type { OrderRow, RenderRow } from "../../lib/db.ts";

/**
 * 启动本地独立端口的 Next.js 生产服务，用于真实 HTTP 路由与安全边界冒烟测试。
 */
async function startNextProductionServer(port: number): Promise<ChildProcess> {
  const nextBin = resolve(process.cwd(), "node_modules/.bin/next");
  const proc = spawn(nextBin, ["start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderrBuf = "";
  proc.stderr?.on("data", (chunk) => {
    stderrBuf += String(chunk);
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/robots.txt`);
      if (res.ok) return proc;
    } catch {
      // 等待服务就绪
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  proc.kill("SIGTERM");
  throw new Error(`Next.js 生产服务未在 20 秒内于端口 ${port} 就绪: ${stderrBuf.trim()}`);
}

test("T8-A 真实 HTTP 生产服务冒烟：全站公开页、SEO/GEO 与 API 鉴权防刷边界 (AC-001, AC-003, AC-008)", async () => {
  const port = 3400 + Math.floor(Math.random() * 400);
  const proc = await startNextProductionServer(port);
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const publicRoutes = [
      "/",
      "/studio",
      "/studio?zone=4b&space=front_yard",
      "/pricing",
      "/projects",
      "/backyard-design-zone-8b",
      "/backyard-design-zone-4b",
      "/trueyard-vs-neighborbrite",
      "/privacy",
      "/terms",
      "/refund",
      "/llms.txt",
      "/robots.txt",
      "/sitemap.xml",
    ];

    for (const route of publicRoutes) {
      const res = await fetch(`${baseUrl}${route}`);
      assert.equal(res.status, 200, `路由 ${route} 应返回 200，实际为 ${res.status}`);
    }

    const seoHtml = await (await fetch(`${baseUrl}/backyard-design-zone-8b`)).text();
    assert.match(seoHtml, /Zone 8b/i);
    assert.match(seoHtml, /application\/ld\+json/);

    const llmsTxt = await (await fetch(`${baseUrl}/llms.txt`)).text();
    assert.match(llmsTxt, /TrueYard/);
    const robotsTxt = await (await fetch(`${baseUrl}/robots.txt`)).text();
    assert.match(robotsTxt, /OAI-SearchBot/);
    assert.match(robotsTxt, /sitemap\.xml/);
    const sitemapXml = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    assert.match(sitemapXml, /backyard-design-zone-8b/);

    // 真实 API 安全边界校验
    const oversizedRes = await fetch(`${baseUrl}/api/upload-url`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contentType: "image/jpeg", fileSize: 25 * 1024 * 1024 }),
    });
    assert.equal(oversizedRes.status, 400);
    const oversizedJson = (await oversizedRes.json()) as { code: string };
    assert.equal(oversizedJson.code, "FILE_TOO_LARGE");

    const disposableRes = await fetch(`${baseUrl}/api/otp/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "test@mailinator.com" }),
    });
    assert.equal(disposableRes.status, 400);
    const disposableJson = (await disposableRes.json()) as { code: string };
    assert.equal(disposableJson.code, "INVALID_EMAIL_DOMAIN");

    assert.equal((await fetch(`${baseUrl}/api/projects`)).status, 401);
    assert.equal(
      (await fetch(`${baseUrl}/api/renders/550e8400-e29b-41d4-a716-446655440000`)).status,
      401
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/webhooks/waffo`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ type: "order.completed" }),
        })
      ).status,
      401
    );
    assert.equal((await fetch(`${baseUrl}/api/cron/reconcile`)).status, 401);

    // 校验自定义 404 页面与真实健康检查端点（无 DB 连接时必须返回 503，绝不假绿）
    const notFoundRes = await fetch(`${baseUrl}/non-existent-yard-route-404`);
    assert.equal(notFoundRes.status, 404);
    const notFoundHtml = await notFoundRes.text();
    assert.match(notFoundHtml, /Start Free Preview/);

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 503);
  } finally {
    proc.kill("SIGTERM");
  }
});

test("T8-B 全链路业务闭环集成冒烟：真图上传 → 78704 → 6位OTP → 生图水印预览 → Waffo解锁2K+PDF → DELETE删图验404 (AC-001 ~ AC-009)", async () => {
  process.env.SESSION_SECRET = "smoke-test-session-secret-32bytes-minimum!!";

  const realBeforeImg = readFileSync(
    resolve(process.cwd(), "public/samples/sample-fence-before.jpg")
  );
  const realAfterImg = readFileSync(
    resolve(process.cwd(), "public/samples/sample-fence-after.jpg")
  );

  const r2Store = new Map<string, Buffer>();
  const otpStore: Array<{
    id: string;
    email: string;
    code_hash: string;
    expires_at: string;
    attempts: number;
    consumed_at: string | null;
  }> = [];
  const users = new Map<
    string,
    { id: string; email: string; free_preview_used: boolean; deleted_at: string | null }
  >();
  const orders = new Map<string, OrderRow & { merchant_external_id?: string | null }>();
  const renders = new Map<string, RenderRow>();

  // Step 1 (AC-001): 申请预签名上传 URL 并写入真图到 R2
  const uploadRes = await handleUploadUrlRequest(
    { contentType: "image/jpeg", fileSize: realBeforeImg.length },
    {
      checkAndRecordIpRateLimit: async () => ({ allowed: true }),
      createPresignedUploadUrl: async ({ key }) => `https://r2.test/put/${key}`,
    },
    { ip: "198.51.100.10" }
  );
  assert.equal(uploadRes.status, 200);
  assert.ok("sourceKey" in uploadRes.body);
  const sourceKey = uploadRes.body.sourceKey;
  const uploadToken = uploadRes.body.uploadToken;
  assert.match(sourceKey, /^free\/tmp\/[0-9a-f-]{36}\.jpg$/);
  r2Store.set(sourceKey, realBeforeImg);

  // Step 2 (AC-003): 发送 6 位 OTP 并核销拿到真实 HttpOnly Session Token
  let capturedOtp = "";
  const otpSendRes = await handleOtpSendRequest(
    { email: "Sarah.Homeowner+promo@gmail.com" },
    { ip: "198.51.100.10" },
    {
      verifyTurnstile: async () => true,
      checkAndRecordIpRateLimit: async () => ({ allowed: true }),
      saveOtp: async ({ email, codeHash, expiresAt }) => {
        otpStore.push({
          id: crypto.randomUUID(),
          email,
          code_hash: codeHash,
          expires_at: expiresAt.toISOString(),
          attempts: 0,
          consumed_at: null,
        });
      },
      sendOtpEmail: async ({ code }) => {
        capturedOtp = code;
      },
    }
  );
  assert.equal(otpSendRes.status, 200);
  assert.match(capturedOtp, /^\d{6}$/);

  const otpVerifyRes = await handleOtpVerifyRequest(
    { email: "sarahhomeowner@gmail.com", code: capturedOtp },
    {
      findLatestActiveOtp: async (email) =>
        otpStore.find((o) => o.email === email && !o.consumed_at) ?? null,
      incrementOtpAttempts: async () => 1,
      consumeOtp: async (otpId) => {
        const rec = otpStore.find((o) => o.id === otpId);
        if (!rec || rec.consumed_at) return false;
        rec.consumed_at = new Date().toISOString();
        return true;
      },
      upsertUser: async (email) => {
        const existing = [...users.values()].find((u) => u.email === email);
        if (existing) return existing;
        const created = {
          id: crypto.randomUUID(),
          email,
          free_preview_used: false,
          deleted_at: null,
        };
        users.set(created.id, created);
        return created;
      },
    }
  );
  assert.equal(otpVerifyRes.status, 200);
  const setCookie = otpVerifyRes.headers?.["Set-Cookie"] || "";
  assert.ok(setCookie.includes("HttpOnly"));
  const tokenMatch = /ty_session=([^;]+)/.exec(setCookie);
  assert.ok(tokenMatch);
  const session = verifySessionToken(tokenMatch[1]);
  assert.ok(session);
  assert.equal(session.email, "sarahhomeowner@gmail.com");

  // Step 3 (AC-002, AC-003): 提交邮编 78704 创建免费生图任务
  const idempotencyKey = crypto.randomUUID();
  const createRes = await handleCreateRender(
    {
      idempotencyKey,
      sourceKey,
      uploadToken,
      zipCode: "78704",
      spaceType: "backyard",
      styleSlug: "native-cottage",
      lowMaintenance: true,
      diyBudget: true,
      showcaseOptIn: false,
    },
    session,
    {
      clientIpHash: "smoke-ip-hash",
      lookupUsdaZoneByZip,
      isValidUsdaZone,
      findRenderByIdempotencyKey: async () => null,
      findActivePaidOrder: async () => null,
      checkFreeDailyBudget: async () => ({
        allowed: true,
        usedMicros: 0,
        limitMicros: 10_000_000,
      }),
      createPaidRenderAtomic: async () => ({ ok: false, reason: "NO_CREDITS" }),
      createFreeRenderAtomic: async (params) => {
        const user = users.get(params.userId)!;
        if (user.free_preview_used) return { ok: false, reason: "FREE_PREVIEW_USED" };
        user.free_preview_used = true;
        const renderId = crypto.randomUUID();
        const nowIso = new Date().toISOString();
        renders.set(renderId, {
          id: renderId,
          user_id: params.userId,
          order_id: null,
          idempotency_key: params.idempotencyKey,
          is_free_preview: true,
          zip_code: params.zipCode,
          usda_zone: params.usdaZone,
          space_type: params.spaceType,
          style_slug: params.styleSlug,
          low_maintenance: params.lowMaintenance,
          diy_budget: params.diyBudget,
          showcase_opt_in: params.showcaseOptIn,
          source_r2_key: params.sourceR2Key,
          preview_r2_key: null,
          hd_r2_key: null,
          pdf_r2_key: null,
          free_rerender_used: false,
          status: "queued",
          error_code: null,
          cost_micros: 0,
          expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(),
          deleted_at: null,
          created_at: nowIso,
          updated_at: nowIso,
        });
        return { ok: true, renderId };
      },
      enqueueRender: async () => {},
      refundOnQueueFailure: async () => true,
    }
  );
  assert.equal(createRes.status, 202);
  assert.equal(createRes.body.usdaZone, "8b");
  const renderId = String(createRes.body.renderId);

  // Step 4 (AC-003, AC-004): Worker 消费任务（真实 sharp 剥 EXIF + 生成 768px 轻水印图）
  const workerResult = await processRenderJob(renderId, {
    claimQueuedRender: async (id) => {
      const r = renders.get(id);
      if (!r || r.status !== "queued") return null;
      r.status = "processing";
      return r;
    },
    getObjectBuffer: async (key) => {
      const buf = r2Store.get(key);
      if (!buf) throw new Error(`Missing R2 key ${key}`);
      return buf;
    },
    stripExifMetadata,
    createWatermarkedPreview,
    putObjectBuffer: async ({ key, body }) => {
      r2Store.set(key, body);
    },
    deleteObjectKeys: async (keys) => {
      let n = 0;
      for (const k of keys) {
        if (r2Store.delete(k)) n++;
      }
      return n;
    },
    imageProvider: {
      generateRedesign: async () => ({
        imageBuffer: realAfterImg,
        provider: "byteplus",
        model: "seedream-5-5-preview",
        costMicros: 20_000,
      }),
    },
    recordDailyCost: async () => {},
    markRenderSucceeded: async (params) => {
      const r = renders.get(params.renderId)!;
      r.status = "succeeded";
      r.source_r2_key = params.sourceR2Key ?? r.source_r2_key;
      r.preview_r2_key = params.previewR2Key;
      r.hd_r2_key = params.hdR2Key;
      r.cost_micros = params.costMicros;
      return true;
    },
    markRenderFailedAndRefundCredit: async () => true,
    getUserEmail: async (uid) => users.get(uid)?.email ?? null,
    sendReadyEmail: async () => {},
  });
  assert.equal(workerResult.ok, true);
  assert.equal(renders.get(renderId)?.status, "succeeded");
  const previewBuf = r2Store.get(renders.get(renderId)!.preview_r2_key!)!;
  const previewMeta = await sharp(previewBuf).metadata();
  assert.equal(previewMeta.width, 768, "免费预览图必须为 768px 宽");

  // Step 5 (AC-004): 付费前拉取结果页（付费墙态：仅前 2 条植物、无高清下载链接）
  const getRenderDeps = {
    findRenderById: async (id: string) => {
      const r = renders.get(id);
      if (!r) return null;
      const ord = r.order_id ? orders.get(r.order_id) : null;
      return { ...r, order_status: ord?.status ?? null };
    },
    createSignedGetUrl: async (key: string) => `https://r2.test/get/${key}`,
    filterPlantsForZone,
  };

  const paywallRes = await handleGetRender(renderId, session, getRenderDeps);
  assert.equal(paywallRes.status, 200);
  assert.equal(paywallRes.body.isUnlocked, false);
  assert.equal(paywallRes.body.hdDownloadUrl, null);
  assert.equal((paywallRes.body.plants as unknown[]).length, 2);

  // Step 6 (AC-005): Waffo 沙盒结账 + 真实 RSA 签名 Webhook 幂等入账 + R2 free/→paid/ 迁移
  const checkoutRes = await handleCheckoutRequest(
    { planCode: "complete_1999", renderId },
    session,
    {
      verifyRenderOwnership: async (id, uid) => {
        const r = renders.get(id);
        return Boolean(r && r.user_id === uid && !r.deleted_at);
      },
      createCheckoutSession: async ({ orderMerchantExternalId }) => ({
        checkoutUrl: `https://pancake.waffo.ai/pay/${orderMerchantExternalId}`,
        sessionId: "waffo_sess_smoke",
        orderReference: orderMerchantExternalId,
      }),
    }
  );
  assert.equal(checkoutRes.status, 200);
  assert.ok("orderReference" in checkoutRes.body);
  const externalId = checkoutRes.body.orderReference;

  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const webhookPayload = JSON.stringify({
    event: "order.completed",
    data: {
      orderId: "waffo_ord_smoke_001",
      orderMerchantExternalId: externalId,
      currency: "USD",
      amountCents: 1999,
      customerEmail: session.email,
      metadata: {
        userId: session.userId,
        planCode: "complete_1999",
        renderId,
      },
    },
  });
  const ts = Date.now();
  const sig = crypto
    .sign("RSA-SHA256", Buffer.from(`${ts}.${webhookPayload}`), privateKey)
    .toString("base64");

  const toInsertedRecord = (o: OrderRow): InsertedOrderRecord => ({
    id: o.id,
    userId: o.user_id,
    morOrderId: o.mor_order_id,
    planCode: o.plan_code,
    amountCents: o.amount_cents,
    designsTotal: o.designs_total,
    expiresAt: o.expires_at,
  });

  const webhookRes = await handleWaffoWebhook(webhookPayload, `t=${ts},v1=${sig}`, {
    verifySignature: async (raw, header) => waffoVerifyWebhook(raw, header ?? null, publicKey),
    insertOrderIdempotent: async (params) => {
      const existing = [...orders.values()].find((o) => o.mor_order_id === params.morOrderId);
      if (existing) return null;
      const ord: OrderRow & { merchant_external_id?: string | null } = {
        id: crypto.randomUUID(),
        user_id: params.userId,
        mor_provider: "waffo",
        mor_order_id: params.morOrderId,
        merchant_external_id: params.merchantExternalId ?? null,
        plan_code: params.planCode,
        amount_cents: params.amountCents,
        designs_total: params.designsTotal,
        designs_remaining: params.designsTotal,
        status: "paid",
        expires_at: params.expiresAt.toISOString(),
        created_at: new Date().toISOString(),
      };
      orders.set(ord.id, ord);
      return toInsertedRecord(ord);
    },
    findOrderByMorId: async (morOrderId) => {
      const ord = [...orders.values()].find((o) => o.mor_order_id === morOrderId);
      return ord ? toInsertedRecord(ord) : null;
    },
    findRenderForMigration: async (id) => {
      const r = renders.get(id);
      return r
        ? {
            id: r.id,
            user_id: r.user_id,
            order_id: r.order_id,
            source_r2_key: r.source_r2_key,
            preview_r2_key: r.preview_r2_key,
            hd_r2_key: r.hd_r2_key,
          }
        : null;
    },
    copyObjectWithVerify: async (src, dst) => {
      const buf = r2Store.get(src);
      assert.ok(buf, `R2 迁移源对象存在: ${src}`);
      r2Store.set(dst, buf);
      return { verified: true, contentLength: buf.length };
    },
    markRenderPaid: async (params) => {
      const r = renders.get(params.renderId)!;
      r.order_id = params.orderId;
      r.is_free_preview = false;
      r.source_r2_key = params.sourceR2Key;
      r.preview_r2_key = params.previewR2Key;
      r.hd_r2_key = params.hdR2Key;
      r.expires_at = params.expiresAt.toISOString();
    },
    findUserEmail: async (uid) => users.get(uid)?.email ?? null,
    sendReceiptEmail: async () => {},
  });
  assert.equal(webhookRes.status, 200);

  // Step 7 (AC-005, AC-007): 校验 2K 高清解锁 + 真实生成 USDA 植物清单 1 页 PDF
  const unlockedRes = await handleGetRender(renderId, session, getRenderDeps);
  assert.equal(unlockedRes.status, 200);
  assert.equal(unlockedRes.body.isUnlocked, true);
  assert.ok(String(unlockedRes.body.hdDownloadUrl).includes("paid/"));

  const plants = filterPlantsForZone({
    usdaZone: "8b",
    spaceType: "backyard",
    styleSlug: "native-cottage",
  });
  const pdfBuf = await renderPlantGuidePdfBuffer({
    renderId,
    zipCode: "78704",
    usdaZone: "8b",
    spaceType: "backyard",
    styleSlug: "native-cottage",
    lowMaintenance: true,
    plants,
    beforeImageBuffer: realBeforeImg,
    afterImageBuffer: realAfterImg,
  });
  assert.equal(pdfBuf.subarray(0, 5).toString("utf8"), "%PDF-");
  assert.ok(NON_CONSTRUCTION_DISCLAIMER.includes("not a licensed landscape construction plan"));

  // Step 8 (AC-009): DELETE 二次确认永久删图，随后 GET /api/renders/[id] 返回 404
  const deleteRes = await handleDeleteAccountRequest(
    { confirmText: "DELETE" },
    session,
    {
      listUserRenderKeys: async (uid) => {
        const keys: string[] = [];
        for (const r of renders.values()) {
          if (r.user_id === uid) {
            for (const k of [r.source_r2_key, r.preview_r2_key, r.hd_r2_key, r.pdf_r2_key]) {
              if (k) keys.push(k);
            }
          }
        }
        return keys;
      },
      findReferencedKeysByOtherActiveRenders: async () => new Set<string>(),
      deleteObjectsByPrefix: async (prefix) => {
        let count = 0;
        for (const k of [...r2Store.keys()]) {
          if (k.startsWith(prefix)) {
            r2Store.delete(k);
            count++;
          }
        }
        return count;
      },
      deleteObjectKeys: async (keys) => {
        let count = 0;
        for (const k of keys) {
          if (r2Store.delete(k)) count++;
        }
        return count;
      },
      markAccountDeletedInTransaction: async (uid) => {
        const u = users.get(uid);
        if (u) u.deleted_at = new Date().toISOString();
        let deletedRendersCount = 0;
        for (const r of renders.values()) {
          if (r.user_id === uid) {
            r.deleted_at = new Date().toISOString();
            deletedRendersCount++;
          }
        }
        let forfeitedOrdersCount = 0;
        for (const o of orders.values()) {
          if (o.user_id === uid && o.status === "paid") {
            o.status = "forfeited_on_delete";
            o.designs_remaining = 0;
            forfeitedOrdersCount++;
          }
        }
        return { deletedRendersCount, forfeitedOrdersCount };
      },
    }
  );
  assert.equal(deleteRes.status, 200);
  assert.equal(r2Store.size, 0, "用户 R2 照片应全部清零");

  const afterDeleteRes = await handleGetRender(renderId, session, getRenderDeps);
  assert.equal(afterDeleteRes.status, 404);
  assert.equal(orders.size, 1, "匿名税务订单记录仍被保留");
});
