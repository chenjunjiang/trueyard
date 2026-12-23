import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createSign, createVerify, generateKeyPairSync } from "node:crypto";
import {
  PLAN_CATALOG,
  WAFFO_CHECKOUT_PATH,
  WAFFO_DEFAULT_REFUND_PATH,
  createWaffoCheckoutSession,
  createWaffoRefund,
  decodeOrderMerchantExternalId,
  encodeOrderMerchantExternalId,
  verifyWaffoWebhookWithEnvKeys,
  waffoSignHeaders,
  waffoVerifyWebhook,
} from "../lib/waffo.ts";
import { handleCheckoutRequest } from "../app/api/checkout/route.ts";
import { handleWaffoWebhook, type InsertedOrderRecord } from "../app/api/webhooks/waffo/route.ts";
import {
  handleRefundRequest,
  type RefundOrderRecord,
} from "../app/api/projects/refund/route.ts";
import { handleDeleteAccountRequest } from "../app/api/projects/delete/route.ts";
import type { SessionPayload } from "../lib/auth.ts";

/** 生成真实 2048-bit RSA 测试密钥对（PKCS8 私钥 + SPKI 公钥）。 */
function generateTestRsaKeyPair(): { privateKeyPem: string; publicKeyPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return {
    privateKeyPem: privateKey,
    publicKeyPem: publicKey,
  };
}

/** 使用测试私钥构造合法的 X-Waffo-Signature 请求头（t=<ms>,v1=<base64>）。 */
function signTestWebhook(
  rawBody: string,
  privateKeyPem: string,
  timestampMs: number
): string {
  const signer = createSign("RSA-SHA256");
  signer.update(`${timestampMs}.${rawBody}`);
  signer.end();
  const sigBase64 = signer.sign(privateKeyPem, "base64");
  return `t=${timestampMs},v1=${sigBase64}`;
}

const TEST_USER_ID = "11111111-2222-4333-8444-555555555555";
const TEST_RENDER_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const TEST_ORDER_ID = "99999999-8888-4777-8666-555555555555";

const TEST_SESSION: SessionPayload = {
  userId: TEST_USER_ID,
  email: "sarah@example.com",
  exp: Math.floor(Date.now() / 1000) + 3600,
};

test("Waffo 签名与验签：真实 RSA 密钥对验证出站签名与入站 Webhook 验签（含篡改与 5 分钟防重放窗口）", async () => {
  const merchantKeys = generateTestRsaKeyPair();
  const webhookKeys = generateTestRsaKeyPair();
  const testModeKeys = generateTestRsaKeyPair();

  // 1. 验证套餐目录配置
  assert.equal(PLAN_CATALOG.start_999.amountCents, 999);
  assert.equal(PLAN_CATALOG.start_999.designsTotal, 15);
  assert.equal(PLAN_CATALOG.complete_1999.amountCents, 1999);
  assert.equal(PLAN_CATALOG.complete_1999.designsTotal, 40);

  // 2. 验证出站 waffoSignHeaders 签名可由对应公钥真实校验通过
  const reqBody = JSON.stringify({ productId: "PROD_START_999", currency: "USD" });
  const nowSec = 1_766_500_000;
  const headers = await waffoSignHeaders(
    "POST",
    WAFFO_CHECKOUT_PATH,
    reqBody,
    "MER_TRUEYARD",
    merchantKeys.privateKeyPem,
    nowSec
  );

  assert.equal(headers["content-type"], "application/json");
  assert.equal(headers["x-merchant-id"], "MER_TRUEYARD");
  assert.equal(headers["x-timestamp"], String(nowSec));
  assert.ok(headers["x-signature"].length > 32);

  const expectedBodyHash = createHash("sha256").update(reqBody).digest("base64");
  const expectedSigningPayload = `POST\n${WAFFO_CHECKOUT_PATH}\n${nowSec}\n${expectedBodyHash}`;
  const verifier = createVerify("RSA-SHA256");
  verifier.update(expectedSigningPayload);
  verifier.end();
  assert.equal(
    verifier.verify(merchantKeys.publicKeyPem, headers["x-signature"], "base64"),
    true
  );

  // 3. 验证入站 waffoVerifyWebhook：合法签名通过
  const rawWebhookBody = JSON.stringify({ event: "order.completed", orderId: "wfo_123" });
  const nowMs = 1_766_500_000_000;
  const validSig = signTestWebhook(rawWebhookBody, webhookKeys.privateKeyPem, nowMs - 10_000);
  assert.equal(
    await waffoVerifyWebhook(rawWebhookBody, validSig, webhookKeys.publicKeyPem, nowMs),
    true
  );

  // 4. 篡改消息体后验签拒绝
  const tamperedBody = JSON.stringify({ event: "order.completed", orderId: "wfo_999" });
  assert.equal(
    await waffoVerifyWebhook(tamperedBody, validSig, webhookKeys.publicKeyPem, nowMs),
    false
  );

  // 5. 篡改签名或格式非法拒绝
  assert.equal(
    await waffoVerifyWebhook(rawWebhookBody, `${validSig.slice(0, -4)}AAAA`, webhookKeys.publicKeyPem, nowMs),
    false
  );
  assert.equal(
    await waffoVerifyWebhook(rawWebhookBody, "bad-header-format", webhookKeys.publicKeyPem, nowMs),
    false
  );

  // 6. 超过 5 分钟防重放窗口（过期 5 分 1 秒 / 未来 5 分 1 秒）拒绝
  const expiredSig = signTestWebhook(
    rawWebhookBody,
    webhookKeys.privateKeyPem,
    nowMs - 5 * 60_000 - 1_000
  );
  assert.equal(
    await waffoVerifyWebhook(rawWebhookBody, expiredSig, webhookKeys.publicKeyPem, nowMs),
    false
  );

  const futureSig = signTestWebhook(
    rawWebhookBody,
    webhookKeys.privateKeyPem,
    nowMs + 5 * 60_000 + 1_000
  );
  assert.equal(
    await waffoVerifyWebhook(rawWebhookBody, futureSig, webhookKeys.publicKeyPem, nowMs),
    false
  );

  // 7. 环境变量主公钥 + WAFFO_ALLOW_TEST_MODE 测试公钥切换校验
  const prevMain = process.env.WAFFO_WEBHOOK_PUBLIC_KEY;
  const prevTest = process.env.WAFFO_WEBHOOK_PUBLIC_KEY_TEST;
  const prevMode = process.env.WAFFO_ALLOW_TEST_MODE;
  try {
    process.env.WAFFO_WEBHOOK_PUBLIC_KEY = webhookKeys.publicKeyPem;
    process.env.WAFFO_WEBHOOK_PUBLIC_KEY_TEST = testModeKeys.publicKeyPem;
    process.env.WAFFO_ALLOW_TEST_MODE = "false";

    const testKeySig = signTestWebhook(rawWebhookBody, testModeKeys.privateKeyPem, nowMs);
    assert.equal(
      await verifyWaffoWebhookWithEnvKeys(rawWebhookBody, testKeySig, nowMs),
      false,
      "未开启 WAFFO_ALLOW_TEST_MODE 时应拒绝测试公钥签名"
    );

    process.env.WAFFO_ALLOW_TEST_MODE = "true";
    assert.equal(
      await verifyWaffoWebhookWithEnvKeys(rawWebhookBody, testKeySig, nowMs),
      true,
      "开启 WAFFO_ALLOW_TEST_MODE=true 后应接受测试公钥签名"
    );
  } finally {
    if (prevMain === undefined) delete process.env.WAFFO_WEBHOOK_PUBLIC_KEY;
    else process.env.WAFFO_WEBHOOK_PUBLIC_KEY = prevMain;
    if (prevTest === undefined) delete process.env.WAFFO_WEBHOOK_PUBLIC_KEY_TEST;
    else process.env.WAFFO_WEBHOOK_PUBLIC_KEY_TEST = prevTest;
    if (prevMode === undefined) delete process.env.WAFFO_ALLOW_TEST_MODE;
    else process.env.WAFFO_ALLOW_TEST_MODE = prevMode;
  }
});

test("Waffo 出站 API 封装：createWaffoCheckoutSession 与 createWaffoRefund 正确签名并解析响应", async () => {
  const merchantKeys = generateTestRsaKeyPair();
  const capturedCalls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    capturedCalls.push({
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: String(init?.body ?? ""),
    });
    if (url.endsWith(WAFFO_CHECKOUT_PATH)) {
      return new Response(
        JSON.stringify({
          data: {
            checkoutUrl: "https://pancake.waffo.ai/checkout/chk_001",
            orderId: "wfo_order_001",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({ data: { refundId: "rf_001", status: "refunded" } }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };

  const checkoutRes = await createWaffoCheckoutSession(
    {
      planCode: "complete_1999",
      orderMerchantExternalId: "ty.chk1.complete_1999.uid1",
      successUrl: "https://www.trueyard.app/projects?checkout=success",
      customerEmail: "sarah@example.com",
    },
    {
      merchantId: "MER_TEST",
      privateKeyPem: merchantKeys.privateKeyPem,
      productId: "PROD_COMPLETE_1999",
      fetchImpl: mockFetch,
    }
  );

  assert.equal(checkoutRes.checkoutUrl, "https://pancake.waffo.ai/checkout/chk_001");
  assert.equal(checkoutRes.orderReference, "wfo_order_001");
  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0].headers["x-merchant-id"], "MER_TEST");
  const checkoutPayload = JSON.parse(capturedCalls[0].body) as Record<string, unknown>;
  assert.equal(checkoutPayload.productId, "PROD_COMPLETE_1999");
  assert.equal(checkoutPayload.productType, "onetime");
  assert.equal(checkoutPayload.currency, "USD");

  const refundRes = await createWaffoRefund(
    {
      orderMerchantExternalId: "wfo_order_001",
      reason: "customer_14d_unused_self_service",
    },
    {
      merchantId: "MER_TEST",
      privateKeyPem: merchantKeys.privateKeyPem,
      fetchImpl: mockFetch,
    }
  );
  assert.equal(refundRes.refundId, "rf_001");
  assert.equal(refundRes.status, "refunded");
  assert.ok(capturedCalls[1].url.endsWith(WAFFO_DEFAULT_REFUND_PATH));
});

test("POST /api/checkout：校验登录、套餐、render 归属并编码 orderMerchantExternalId", async () => {
  // 未登录返回 401
  const unauth = await handleCheckoutRequest({ planCode: "start_999" }, null);
  assert.equal(unauth.status, 401);

  // 非法套餐返回 400
  const badPlan = await handleCheckoutRequest({ planCode: "monthly_sub" }, TEST_SESSION);
  assert.equal(badPlan.status, 400);
  assert.ok("code" in badPlan.body && badPlan.body.code === "INVALID_PLAN");

  // 不属于当前用户的 renderId 返回 404
  const foreignRender = await handleCheckoutRequest(
    { planCode: "start_999", renderId: TEST_RENDER_ID },
    TEST_SESSION,
    {
      verifyRenderOwnership: async () => false,
    }
  );
  assert.equal(foreignRender.status, 404);

  // 合法请求返回 200 并正确绑定 externalId
  let capturedExternalId = "";
  let capturedSuccessUrl = "";
  const okRes = await handleCheckoutRequest(
    { planCode: "complete_1999", renderId: TEST_RENDER_ID },
    TEST_SESSION,
    {
      verifyRenderOwnership: async (rId, uId) => rId === TEST_RENDER_ID && uId === TEST_USER_ID,
      generateCheckoutId: () => "chk998877",
      siteUrl: "https://www.trueyard.app",
      createCheckoutSession: async (input) => {
        capturedExternalId = input.orderMerchantExternalId;
        capturedSuccessUrl = input.successUrl;
        return {
          checkoutUrl: "https://pancake.waffo.ai/pay/sess_xyz",
          orderReference: "sess_xyz",
        };
      },
    }
  );

  assert.equal(okRes.status, 200);
  assert.deepEqual(okRes.body, {
    checkoutUrl: "https://pancake.waffo.ai/pay/sess_xyz",
    orderReference: "sess_xyz",
  });
  assert.equal(
    capturedSuccessUrl,
    `https://www.trueyard.app/result/${TEST_RENDER_ID}?checkout=success`
  );

  const decoded = decodeOrderMerchantExternalId(capturedExternalId);
  assert.deepEqual(decoded, {
    checkoutId: "chk998877",
    planCode: "complete_1999",
    userId: TEST_USER_ID,
    renderId: TEST_RENDER_ID,
  });
});

test("POST /api/webhooks/waffo：同一支付 Webhook 重放 2 次仅入账 1 次，且 R2 free/->paid/ 迁移并 HEAD 校验", async () => {
  const webhookKeys = generateTestRsaKeyPair();
  const fixedNow = new Date("2026-12-23T12:00:00.000Z");

  const externalId = encodeOrderMerchantExternalId({
    checkoutId: "chk123",
    planCode: "start_999",
    userId: TEST_USER_ID,
    renderId: TEST_RENDER_ID,
  });

  const rawBody = JSON.stringify({
    event: "order.completed",
    data: {
      orderId: "wfo_ord_20261223_001",
      orderMerchantExternalId: externalId,
      customerEmail: "sarah@example.com",
    },
  });
  const sigHeader = signTestWebhook(rawBody, webhookKeys.privateKeyPem, fixedNow.getTime());

  // 非法签名立即返回 401
  const badSigRes = await handleWaffoWebhook(rawBody, "t=123,v1=invalid", {
    verifySignature: (b, s, ms) => waffoVerifyWebhook(b, s, webhookKeys.publicKeyPem, ms),
    now: () => fixedNow,
  });
  assert.equal(badSigRes.status, 401);

  // 内存态模拟数据库唯一约束、R2 桶对象与邮件记录
  const ordersByMorId = new Map<string, InsertedOrderRecord>();
  const r2Copies: Array<{ src: string; dest: string }> = [];
  const paidRenderUpdates: Array<{
    renderId: string;
    orderId: string;
    sourceR2Key: string;
    previewR2Key: string | null;
    hdR2Key: string | null;
    expiresAt: Date;
  }> = [];
  const sentReceipts: Array<{ to: string; morOrderId: string; projectsUrl: string }> = [];

  const deps = {
    verifySignature: (b: string, s: string | null | undefined, ms?: number) =>
      waffoVerifyWebhook(b, s, webhookKeys.publicKeyPem, ms),
    now: () => fixedNow,
    siteUrl: "https://www.trueyard.app",
    insertOrderIdempotent: async (input: {
      userId: string;
      morOrderId: string;
      planCode: "start_999" | "complete_1999";
      amountCents: number;
      designsTotal: number;
      expiresAt: Date;
    }): Promise<InsertedOrderRecord | null> => {
      if (ordersByMorId.has(input.morOrderId)) {
        return null; // 模拟 ON CONFLICT (mor_order_id) DO NOTHING
      }
      const record: InsertedOrderRecord = {
        id: TEST_ORDER_ID,
        userId: input.userId,
        morOrderId: input.morOrderId,
        planCode: input.planCode,
        amountCents: input.amountCents,
        designsTotal: input.designsTotal,
        expiresAt: input.expiresAt.toISOString(),
      };
      ordersByMorId.set(input.morOrderId, record);
      return record;
    },
    findRenderForMigration: async () => ({
      id: TEST_RENDER_ID,
      user_id: TEST_USER_ID,
      source_r2_key: `free/${TEST_USER_ID}/${TEST_RENDER_ID}_src.jpg`,
      preview_r2_key: `free/${TEST_USER_ID}/${TEST_RENDER_ID}_preview.jpg`,
      hd_r2_key: `free/${TEST_USER_ID}/${TEST_RENDER_ID}_hd.jpg`,
    }),
    copyObjectWithVerify: async (src: string, dest: string) => {
      r2Copies.push({ src, dest });
      return { verified: true, contentLength: 245_000 };
    },
    markRenderPaid: async (input: {
      renderId: string;
      userId: string;
      orderId: string;
      sourceR2Key: string;
      previewR2Key: string | null;
      hdR2Key: string | null;
      expiresAt: Date;
    }) => {
      paidRenderUpdates.push({
        renderId: input.renderId,
        orderId: input.orderId,
        sourceR2Key: input.sourceR2Key,
        previewR2Key: input.previewR2Key,
        hdR2Key: input.hdR2Key,
        expiresAt: input.expiresAt,
      });
    },
    findUserEmail: async () => "sarah@example.com",
    sendReceiptEmail: async (input: {
      to: string;
      morOrderId: string;
      projectsUrl: string;
    }) => {
      sentReceipts.push({
        to: input.to,
        morOrderId: input.morOrderId,
        projectsUrl: input.projectsUrl,
      });
    },
  };

  // 第 1 次投递：正常入账 + R2 迁移 + 发收据
  const firstRes = await handleWaffoWebhook(rawBody, sigHeader, deps);
  assert.equal(firstRes.status, 200);
  assert.equal(firstRes.body.ok, true);
  assert.equal(firstRes.body.duplicate, false);
  assert.equal(firstRes.body.orderId, TEST_ORDER_ID);
  assert.equal(firstRes.body.migratedRenderId, TEST_RENDER_ID);

  // 第 2 次重放：严格幂等，不重复入账、不重复迁移、不重复发信
  const replayRes = await handleWaffoWebhook(rawBody, sigHeader, deps);
  assert.equal(replayRes.status, 200);
  assert.equal(replayRes.body.ok, true);
  assert.equal(replayRes.body.duplicate, true);

  assert.equal(ordersByMorId.size, 1, "同一 Webhook 重放 2 次必须只入账 1 次");
  assert.equal(r2Copies.length, 3, "仅在第 1 次执行 source/preview/hd 三张图 free/->paid/ 迁移");
  assert.deepEqual(r2Copies, [
    {
      src: `free/${TEST_USER_ID}/${TEST_RENDER_ID}_src.jpg`,
      dest: `paid/${TEST_USER_ID}/${TEST_RENDER_ID}_src.jpg`,
    },
    {
      src: `free/${TEST_USER_ID}/${TEST_RENDER_ID}_preview.jpg`,
      dest: `paid/${TEST_USER_ID}/${TEST_RENDER_ID}_preview.jpg`,
    },
    {
      src: `free/${TEST_USER_ID}/${TEST_RENDER_ID}_hd.jpg`,
      dest: `paid/${TEST_USER_ID}/${TEST_RENDER_ID}_hd.jpg`,
    },
  ]);

  assert.equal(paidRenderUpdates.length, 1);
  assert.equal(paidRenderUpdates[0].orderId, TEST_ORDER_ID);
  assert.equal(
    paidRenderUpdates[0].hdR2Key,
    `paid/${TEST_USER_ID}/${TEST_RENDER_ID}_hd.jpg`
  );
  // 校验 180 天保留期
  const diffDays =
    (paidRenderUpdates[0].expiresAt.getTime() - fixedNow.getTime()) / (24 * 60 * 60 * 1000);
  assert.equal(diffDays, 180);

  assert.equal(sentReceipts.length, 1);
  assert.equal(sentReceipts[0].morOrderId, "wfo_ord_20261223_001");
  assert.equal(sentReceipts[0].projectsUrl, "https://www.trueyard.app/projects");

  // 退款 Webhook 幂等测试
  let refundUpdateCount = 0;
  let refundedFlag = false;
  const refundWebhookBody = JSON.stringify({
    event: "refund.succeeded",
    data: { orderId: "wfo_ord_20261223_001" },
  });
  const refundSig = signTestWebhook(
    refundWebhookBody,
    webhookKeys.privateKeyPem,
    fixedNow.getTime()
  );
  const refundEventRes = await handleWaffoWebhook(refundWebhookBody, refundSig, {
    verifySignature: (b, s, ms) => waffoVerifyWebhook(b, s, webhookKeys.publicKeyPem, ms),
    now: () => fixedNow,
    markOrderRefundedIdempotent: async (morId) => {
      assert.equal(morId, "wfo_ord_20261223_001");
      if (refundedFlag) return false;
      refundedFlag = true;
      refundUpdateCount += 1;
      return true;
    },
  });
  assert.equal(refundEventRes.status, 200);
  assert.equal(refundEventRes.body.refunded, true);
  assert.equal(refundUpdateCount, 1);

  // P0-3：Webhook 重放时若订单已存在但 render 尚未绑定，应幂等续跑 R2 迁移；收据邮件失败不阻断 200
  let resumedMigrationCalled = false;
  const replayResumeRes = await handleWaffoWebhook(rawBody, sigHeader, {
    ...deps,
    findOrderByMorId: async (morId) => ordersByMorId.get(morId) ?? null,
    findRenderForMigration: async () => ({
      id: TEST_RENDER_ID,
      user_id: TEST_USER_ID,
      order_id: null,
      source_r2_key: `free/${TEST_USER_ID}/${TEST_RENDER_ID}_src.jpg`,
      preview_r2_key: null,
      hd_r2_key: null,
    }),
    markRenderPaid: async () => {
      resumedMigrationCalled = true;
    },
  });
  assert.equal(replayResumeRes.status, 200);
  assert.equal(replayResumeRes.body.duplicate, true);
  assert.equal(replayResumeRes.body.migratedRenderId, TEST_RENDER_ID);
  assert.equal(resumedMigrationCalled, true);

  // P1-1：非 USD 币种与低价篡改金额必须 400 拒绝；乱序先到的 refund.succeeded 返回 500 触发重试
  const eurBody = JSON.stringify({
    event: "order.completed",
    data: {
      orderId: "wfo_eur_001",
      orderMerchantExternalId: externalId,
      currency: "EUR",
      amountCents: 999,
    },
  });
  const eurSig = signTestWebhook(eurBody, webhookKeys.privateKeyPem, fixedNow.getTime());
  const eurRes = await handleWaffoWebhook(eurBody, eurSig, deps);
  assert.equal(eurRes.status, 400);
  assert.equal(eurRes.body.code, "INVALID_CURRENCY");

  const underpaidBody = JSON.stringify({
    event: "order.completed",
    data: {
      orderId: "wfo_cheap_001",
      orderMerchantExternalId: externalId,
      currency: "USD",
      amountCents: 100,
    },
  });
  const underpaidSig = signTestWebhook(underpaidBody, webhookKeys.privateKeyPem, fixedNow.getTime());
  const underpaidRes = await handleWaffoWebhook(underpaidBody, underpaidSig, deps);
  assert.equal(underpaidRes.status, 400);
  assert.equal(underpaidRes.body.code, "AMOUNT_MISMATCH");

  const outOfOrderRefundRes = await handleWaffoWebhook(refundWebhookBody, refundSig, {
    verifySignature: (b, s, ms) => waffoVerifyWebhook(b, s, webhookKeys.publicKeyPem, ms),
    now: () => fixedNow,
    markOrderRefundedIdempotent: async () => "not_found",
  });
  assert.equal(outOfOrderRefundRes.status, 500);
  assert.equal(outOfOrderRefundRes.body.code, "ORDER_NOT_FOUND_RETRY");
});

test("POST /api/projects/refund：14 天 0 消耗自动秒退成功；已消耗 1 次或超 14 天拒绝；上游失败回滚", async () => {
  const now = new Date("2026-12-23T12:00:00.000Z");

  // 场景 A：14 天内且 0 消耗 -> 原子冻结 -> 调 Waffo Refund（优先 merchant_external_id）-> 置 refunded + 发凭证邮件
  const orderA: RefundOrderRecord = {
    id: TEST_ORDER_ID,
    user_id: TEST_USER_ID,
    mor_order_id: "wfo_ord_unused_001",
    merchant_external_id: "ty.chk123.start_999.uid1",
    plan_code: "start_999",
    amount_cents: 999,
    designs_total: 15,
    designs_remaining: 15,
    status: "paid",
    created_at: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString(), // 3 天前
  };
  const callTrace: string[] = [];

  const resA = await handleRefundRequest({ orderId: TEST_ORDER_ID }, TEST_SESSION, {
    now: () => now,
    freezeOrderForRefundAtomic: async () => {
      callTrace.push("freeze");
      orderA.status = "refund_pending";
      orderA.designs_remaining = 0;
      return { ...orderA };
    },
    callWaffoRefund: async (input) => {
      callTrace.push(`waffo:${input.orderMerchantExternalId}`);
      assert.equal(orderA.status, "refund_pending", "调用 Waffo 前必须先冻结订单");
      assert.equal(orderA.designs_remaining, 0, "调用 Waffo 前必须冻结剩余额度为 0");
      return { refundId: "rf_waffo_777", status: "refunded" };
    },
    markOrderRefunded: async () => {
      callTrace.push("mark_refunded");
      orderA.status = "refunded";
    },
    sendRefundReceiptEmail: async (input) => {
      callTrace.push(`email:${input.to}:${input.refundId}`);
      throw new Error("Resend transient error"); // 邮件失败绝不阻断 200
    },
  });

  assert.equal(resA.status, 200);
  assert.deepEqual(resA.body, {
    ok: true,
    orderId: TEST_ORDER_ID,
    morOrderId: "wfo_ord_unused_001",
    status: "refunded",
    amountCents: 999,
    refundId: "rf_waffo_777",
  });
  assert.equal(orderA.status, "refunded");
  assert.deepEqual(callTrace, [
    "freeze",
    "waffo:ty.chk123.start_999.uid1",
    "mark_refunded",
    "email:sarah@example.com:rf_waffo_777",
  ]);

  // 场景 B：已消耗 1 次（14/15）-> 拒绝 409 CREDITS_ALREADY_USED 且绝不调 Waffo
  let waffoCalledOnUsed = false;
  const resUsed = await handleRefundRequest({ orderId: TEST_ORDER_ID }, TEST_SESSION, {
    now: () => now,
    freezeOrderForRefundAtomic: async () => null,
    findOrderByIdForUser: async () => ({
      ...orderA,
      status: "paid",
      designs_total: 15,
      designs_remaining: 14,
      created_at: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString(),
    }),
    callWaffoRefund: async () => {
      waffoCalledOnUsed = true;
      return { refundId: "never", status: "refunded" };
    },
  });
  assert.equal(resUsed.status, 409);
  assert.ok("code" in resUsed.body && resUsed.body.code === "CREDITS_ALREADY_USED");
  assert.equal(waffoCalledOnUsed, false);

  // 场景 C：超过 14 天（15 天前）-> 拒绝 409 REFUND_WINDOW_EXPIRED 且绝不调 Waffo
  let waffoCalledOnExpired = false;
  const resExpired = await handleRefundRequest({ orderId: TEST_ORDER_ID }, TEST_SESSION, {
    now: () => now,
    freezeOrderForRefundAtomic: async () => null,
    findOrderByIdForUser: async () => ({
      ...orderA,
      status: "paid",
      designs_total: 15,
      designs_remaining: 15,
      created_at: new Date(now.getTime() - 15 * 24 * 60 * 60 * 1000).toISOString(),
    }),
    callWaffoRefund: async () => {
      waffoCalledOnExpired = true;
      return { refundId: "never", status: "refunded" };
    },
  });
  assert.equal(resExpired.status, 409);
  assert.ok("code" in resExpired.body && resExpired.body.code === "REFUND_WINDOW_EXPIRED");
  assert.equal(waffoCalledOnExpired, false);

  // 场景 D：上游 Waffo Refund 失败 -> 回滚 status='paid' 与 designs_remaining=designs_total 并返回 502
  const orderRollback: RefundOrderRecord = {
    id: TEST_ORDER_ID,
    user_id: TEST_USER_ID,
    mor_order_id: "wfo_ord_rollback_001",
    plan_code: "complete_1999",
    amount_cents: 1999,
    designs_total: 40,
    designs_remaining: 40,
    status: "paid",
    created_at: new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000).toISOString(),
  };

  const resFail = await handleRefundRequest({ orderId: TEST_ORDER_ID }, TEST_SESSION, {
    now: () => now,
    freezeOrderForRefundAtomic: async () => {
      orderRollback.status = "refund_pending";
      orderRollback.designs_remaining = 0;
      return { ...orderRollback };
    },
    callWaffoRefund: async () => {
      throw new Error("Waffo upstream 503");
    },
    rollbackRefundFreeze: async (_id, designsTotal) => {
      orderRollback.status = "paid";
      orderRollback.designs_remaining = designsTotal;
    },
  });
  assert.equal(resFail.status, 502);
  assert.ok("code" in resFail.body && resFail.body.code === "REFUND_PROVIDER_ERROR");
  assert.equal(orderRollback.status, "paid");
  assert.equal(orderRollback.designs_remaining, 40);
});

test("POST /api/projects/delete：非 DELETE 拒绝删图；输入 DELETE 后清零 R2、软删用户与 renders 且保留匿名订单记录", async () => {
  let r2Touched = false;
  let dbTouched = false;

  // 1. 非 "DELETE"（小写、空串、其他文本）均返回 400 CONFIRMATION_REQUIRED，绝不删图
  for (const badConfirm of ["delete", "", "CONFIRM", "DELETE ", null, undefined]) {
    const badRes = await handleDeleteAccountRequest(
      { confirmText: badConfirm },
      TEST_SESSION,
      {
        deleteObjectsByPrefix: async () => {
          r2Touched = true;
          return 0;
        },
        markAccountDeletedInTransaction: async () => {
          dbTouched = true;
          return { deletedRendersCount: 0, forfeitedOrdersCount: 0 };
        },
      }
    );
    assert.equal(badRes.status, 400);
    assert.ok("code" in badRes.body && badRes.body.code === "CONFIRMATION_REQUIRED");
  }
  assert.equal(r2Touched, false);
  assert.equal(dbTouched, false);

  // 2. 精确输入 "DELETE" 后彻底清空 R2 并保留匿名订单税务记录
  const r2Bucket = new Set<string>([
    `free/${TEST_USER_ID}/r1_src.jpg`,
    `free/${TEST_USER_ID}/r1_preview.jpg`,
    `paid/${TEST_USER_ID}/r2_hd.jpg`,
    `paid/${TEST_USER_ID}/r2_plants.pdf`,
    "free/tmp/legacy-upload.jpg",
    "paid/other-user/keep-me.jpg",
  ]);

  const dbState = {
    user: { id: TEST_USER_ID, deleted_at: null as string | null },
    renders: [
      { id: "r1", user_id: TEST_USER_ID, deleted_at: null as string | null },
      { id: "r2", user_id: TEST_USER_ID, deleted_at: null as string | null },
    ],
    orders: [
      {
        id: TEST_ORDER_ID,
        user_id: TEST_USER_ID,
        mor_order_id: "wfo_tax_keep_001",
        amount_cents: 1999,
        designs_remaining: 38,
        status: "paid",
      },
    ],
  };

  const deletedPrefixes: string[] = [];
  const deletedExtraKeys: string[] = [];
  const execOrder: string[] = [];

  const okRes = await handleDeleteAccountRequest({ confirmText: "DELETE" }, TEST_SESSION, {
    listUserRenderKeys: async () => [
      `free/${TEST_USER_ID}/r1_src.jpg`,
      `paid/${TEST_USER_ID}/r2_hd.jpg`,
      "free/tmp/legacy-upload.jpg",
      "paid/other-user/keep-me.jpg", // 模拟恶意混入他人前缀 key，必须被拦截
    ],
    findReferencedKeysByOtherActiveRenders: async () => new Set(),
    deleteObjectsByPrefix: async (prefix) => {
      execOrder.push(`r2:${prefix}`);
      deletedPrefixes.push(prefix);
      let count = 0;
      for (const key of [...r2Bucket]) {
        if (key.startsWith(prefix)) {
          r2Bucket.delete(key);
          count += 1;
        }
      }
      return count;
    },
    deleteObjectKeys: async (keys) => {
      execOrder.push("r2:extra");
      deletedExtraKeys.push(...keys);
      let count = 0;
      for (const key of keys) {
        if (r2Bucket.delete(key)) count += 1;
      }
      return count;
    },
    markAccountDeletedInTransaction: async () => {
      execOrder.push("db_tx");
      const deletedIso = new Date().toISOString();
      dbState.user.deleted_at = deletedIso;
      for (const r of dbState.renders) r.deleted_at = deletedIso;
      let forfeited = 0;
      for (const o of dbState.orders) {
        if (o.status === "paid" || o.status === "refund_pending") {
          o.status = "forfeited_on_delete";
          o.designs_remaining = 0;
          forfeited += 1;
        }
      }
      return {
        deletedRendersCount: dbState.renders.length,
        forfeitedOrdersCount: forfeited,
      };
    },
  });

  assert.equal(okRes.status, 200);
  assert.equal(execOrder[0], "db_tx", "CCPA 删号必须先提交 DB 软删事务再清理 R2");
  assert.deepEqual(okRes.body, {
    ok: true,
    deletedObjectsCount: 5,
    deletedRendersCount: 2,
    forfeitedOrdersCount: 1,
  });
  assert.deepEqual(deletedPrefixes, [
    `free/${TEST_USER_ID}/`,
    `paid/${TEST_USER_ID}/`,
  ]);
  assert.deepEqual(deletedExtraKeys, ["free/tmp/legacy-upload.jpg"]);

  // 当前用户的全部 R2 文件已清零，其他用户文件不受影响
  assert.deepEqual([...r2Bucket], ["paid/other-user/keep-me.jpg"]);

  // 用户与 renders 标记删除，且匿名订单税务记录完整保留（仅作废剩余额度）
  assert.ok(dbState.user.deleted_at !== null);
  assert.ok(dbState.renders.every((r) => r.deleted_at !== null));
  assert.equal(dbState.orders.length, 1, "必须保留匿名订单税务记录");
  assert.equal(dbState.orders[0].mor_order_id, "wfo_tax_keep_001");
  assert.equal(dbState.orders[0].amount_cents, 1999);
  assert.equal(dbState.orders[0].status, "forfeited_on_delete");
  assert.equal(dbState.orders[0].designs_remaining, 0);

  // 清除会话 Cookie
  assert.ok(okRes.headers?.["Set-Cookie"]?.includes("Max-Age=0"));
});
