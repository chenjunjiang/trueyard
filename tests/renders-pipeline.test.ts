import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { createUploadToken } from "../lib/auth.ts";
import type { OrderRow, RenderRow, SpaceType } from "../lib/db.ts";
import { createWatermarkedPreview, stripExifMetadata } from "../lib/r2.ts";
import {
  buildStructurePreservingPrompt,
  BytePlusSeedreamProvider,
  FallbackImageProvider,
  GeminiImageProvider,
  ImageProviderError,
  type ImageProvider,
} from "../lib/image-provider.ts";
import {
  handleCreateRender,
  type CreateRenderDeps,
  type SessionPayload,
} from "../app/api/renders/route.ts";
import {
  processRenderJob,
  verifyQStashSignatureIfConfigured,
  type WorkerDeps,
} from "../app/api/renders/worker/route.ts";
import { handleGetRender, type GetRenderDeps } from "../app/api/renders/[id]/route.ts";
import { handleRerender, type RerenderDeps } from "../app/api/renders/[id]/rerender/route.ts";
import { handleCompare4, type Compare4Deps } from "../app/api/renders/[id]/compare4/route.ts";
import {
  handleReconcile,
  verifyCronSecret,
  type ReconcileDeps,
} from "../app/api/cron/reconcile/route.ts";

/** 生成一张带真实 EXIF 元数据的测试 JPEG Buffer。 */
async function createTestJpegWithExif(width = 1200, height = 900): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 95, g: 132, b: 84 },
    },
  })
    .withExif({
      IFD0: {
        Make: "Apple",
        Model: "iPhone 15 Pro",
      },
    })
    .jpeg({ quality: 82 })
    .toBuffer();
}

/** 构造一套内存状态机，真实模拟用户、订单、任务、日熔断账本与 R2 对象。 */
function createInMemoryPipelineStore() {
  const users = new Map<string, { id: string; email: string; free_preview_used: boolean }>();
  const orders = new Map<string, OrderRow>();
  const renders = new Map<string, RenderRow>();
  const r2Objects = new Map<string, Buffer>();
  const enqueuedIds: string[] = [];
  const emailsSent: Array<{ email: string; renderId: string; usdaZone: string }> = [];
  const ledger = { freeCostMicros: 0, paidCostMicros: 0 };
  const ipCounts = new Map<string, number>();

  function addUser(email = "homeowner@example.com", freePreviewUsed = false): SessionPayload {
    const id = randomUUID();
    users.set(id, { id, email, free_preview_used: freePreviewUsed });
    return { userId: id, email, exp: Date.now() + 3600_000 };
  }

  function addOrder(
    userId: string,
    planCode: "start_999" | "complete_1999",
    designsRemaining: number
  ): OrderRow {
    const designsTotal = planCode === "complete_1999" ? 40 : 15;
    const order: OrderRow = {
      id: randomUUID(),
      user_id: userId,
      mor_provider: "waffo",
      mor_order_id: `mor_${randomUUID()}`,
      plan_code: planCode,
      amount_cents: planCode === "complete_1999" ? 1999 : 999,
      designs_total: designsTotal,
      designs_remaining: designsRemaining,
      status: "paid",
      expires_at: new Date(Date.now() + 180 * 86400_000).toISOString(),
      created_at: new Date().toISOString(),
    };
    orders.set(order.id, order);
    return order;
  }

  function markRenderFailedAndRefundCredit(renderId: string, errorCode: string): boolean {
    const row = renders.get(renderId);
    if (!row || (row.status !== "queued" && row.status !== "processing")) {
      return false;
    }
    row.status = "failed";
    row.error_code = errorCode;
    row.cost_micros = 0;
    row.updated_at = new Date().toISOString();

    if (row.order_id) {
      if (row.credit_charged !== false) {
        const order = orders.get(row.order_id);
        if (order && order.status === "paid") {
          order.designs_remaining = Math.min(order.designs_total, order.designs_remaining + 1);
        }
      } else if (row.parent_render_id) {
        const parent = renders.get(row.parent_render_id);
        if (parent) {
          parent.free_rerender_used = false;
        }
      }
    } else if (row.is_free_preview) {
      const user = users.get(row.user_id);
      if (user) {
        user.free_preview_used = false;
      }
      ledger.freeCostMicros = Math.max(0, ledger.freeCostMicros - 30_000);
    }
    return true;
  }

  function makeCreateRenderDeps(options?: {
    freeBudgetLimitMicros?: number;
    clientIpHash?: string;
    enqueueShouldFail?: boolean;
  }): CreateRenderDeps {
    const limitMicros = options?.freeBudgetLimitMicros ?? 10_000_000;
    return {
      clientIpHash: options?.clientIpHash ?? "ip_hash_default",
      lookupUsdaZoneByZip(zipCode) {
        if (zipCode === "78704") return { zip: "78704", zone: "8b", tempRangeF: "15 to 20 F" };
        if (zipCode === "90210") return { zip: "90210", zone: "10b", tempRangeF: "35 to 40 F" };
        return null;
      },
      isValidUsdaZone(zone) {
        return /^(?:[3-9]|1[01])[ab]$/.test(zone);
      },
      async findRenderByIdempotencyKey(idempotencyKey) {
        for (const r of renders.values()) {
          if (r.idempotency_key === idempotencyKey) return r;
        }
        return null;
      },
      async findActivePaidOrder(userId, preferredOrderId) {
        if (preferredOrderId) {
          const preferred = orders.get(preferredOrderId);
          if (
            preferred &&
            preferred.user_id === userId &&
            preferred.status === "paid" &&
            preferred.designs_remaining > 0 &&
            new Date(preferred.expires_at).getTime() > Date.now()
          ) {
            return preferred;
          }
        }
        for (const order of orders.values()) {
          if (
            order.user_id === userId &&
            order.status === "paid" &&
            order.designs_remaining > 0 &&
            new Date(order.expires_at).getTime() > Date.now()
          ) {
            return order;
          }
        }
        return null;
      },
      async checkFreeDailyBudget() {
        return {
          allowed: ledger.freeCostMicros < limitMicros,
          usedMicros: ledger.freeCostMicros,
          limitMicros,
        };
      },
      async createPaidRenderAtomic(params) {
        const order = orders.get(params.orderId);
        if (!order || order.user_id !== params.userId || order.designs_remaining < 1) {
          return { ok: false, reason: "NO_CREDITS" };
        }
        order.designs_remaining -= 1;
        const id = randomUUID();
        const now = new Date().toISOString();
        renders.set(id, {
          id,
          user_id: params.userId,
          order_id: order.id,
          idempotency_key: params.idempotencyKey,
          is_free_preview: false,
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
          expires_at: order.expires_at,
          deleted_at: null,
          created_at: now,
          updated_at: now,
        });
        return { ok: true, renderId: id };
      },
      async createFreeRenderAtomic(params) {
        const user = users.get(params.userId);
        if (!user || user.free_preview_used) {
          return { ok: false, reason: "FREE_PREVIEW_USED" };
        }
        const count = ipCounts.get(params.clientIpHash) ?? 0;
        if (count >= params.maxFreePerIp24h) {
          return { ok: false, reason: "RATE_LIMITED" };
        }
        if (ledger.freeCostMicros + 30_000 > limitMicros) {
          return { ok: false, reason: "DAILY_BUDGET_CAP" };
        }
        user.free_preview_used = true;
        ipCounts.set(params.clientIpHash, count + 1);
        ledger.freeCostMicros += 30_000;
        const id = randomUUID();
        const now = new Date();
        renders.set(id, {
          id,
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
          expires_at: new Date(now.getTime() + 7 * 86400_000).toISOString(),
          deleted_at: null,
          created_at: now.toISOString(),
          updated_at: now.toISOString(),
        });
        return { ok: true, renderId: id };
      },
      async enqueueRender(renderId) {
        if (options?.enqueueShouldFail) {
          throw new Error("QStash unreachable");
        }
        enqueuedIds.push(renderId);
      },
      async refundOnQueueFailure(renderId, errorCode) {
        return markRenderFailedAndRefundCredit(renderId, errorCode);
      },
    };
  }

  function makeWorkerDeps(imageProvider: ImageProvider): WorkerDeps {
    return {
      async claimQueuedRender(renderId) {
        const row = renders.get(renderId);
        if (!row || row.status !== "queued" || row.deleted_at !== null) return null;
        row.status = "processing";
        row.updated_at = new Date().toISOString();
        return row;
      },
      async getObjectBuffer(key) {
        const buf = r2Objects.get(key);
        if (!buf) throw new Error(`R2 object missing: ${key}`);
        return buf;
      },
      stripExifMetadata,
      imageProvider,
      createWatermarkedPreview,
      async putObjectBuffer(input) {
        r2Objects.set(input.key, input.body);
      },
      async deleteObjectKeys(keys) {
        let count = 0;
        for (const k of keys) {
          if (r2Objects.delete(k)) count++;
        }
        return count;
      },
      async recordDailyCost(tier, costMicros) {
        if (tier === "free") ledger.freeCostMicros += costMicros;
        else ledger.paidCostMicros += costMicros;
      },
      async markRenderSucceeded(params) {
        const row = renders.get(params.renderId);
        if (!row || row.deleted_at !== null) return false;
        row.status = "succeeded";
        if (params.sourceR2Key) {
          row.source_r2_key = params.sourceR2Key;
        }
        row.hd_r2_key = params.hdR2Key;
        row.preview_r2_key = params.previewR2Key;
        row.cost_micros = params.costMicros;
        row.error_code = null;
        row.updated_at = new Date().toISOString();
        return true;
      },
      async markRenderFailedAndRefundCredit(renderId, errorCode) {
        return markRenderFailedAndRefundCredit(renderId, errorCode);
      },
      async getUserEmail(userId) {
        return users.get(userId)?.email ?? null;
      },
      async sendReadyEmail(params) {
        emailsSent.push({
          email: params.email,
          renderId: params.renderId,
          usdaZone: params.usdaZone,
        });
      },
    };
  }

  return {
    users,
    orders,
    renders,
    r2Objects,
    enqueuedIds,
    emailsSent,
    ledger,
    addUser,
    addOrder,
    markRenderFailedAndRefundCredit,
    makeCreateRenderDeps,
    makeWorkerDeps,
  };
}

test("ImageProvider Prompt 显式锁定房屋、门窗、木栅栏、gates 与 driveways，且主通道失败时自动降级热备 Gemini", async () => {
  const srcBuf = await createTestJpegWithExif(800, 600);
  const prompt = buildStructurePreservingPrompt({
    imageBuffer: srcBuf,
    usdaZone: "8b",
    spaceType: "backyard",
    styleSlug: "native-cottage",
    lowMaintenance: true,
    diyBudget: true,
  });

  assert.match(prompt, /house structure/i);
  assert.match(prompt, /windows/i);
  assert.match(prompt, /doors/i);
  assert.match(prompt, /wooden fences/i);
  assert.match(prompt, /gates/i);
  assert.match(prompt, /driveways/i);
  assert.match(prompt, /USDA.*8b/i);

  const outputImg = await createTestJpegWithExif(1024, 768);
  const byteplus = new BytePlusSeedreamProvider({
    apiKey: "bp-test-key",
    fetchImpl: async () => {
      const err = new Error("Request timed out");
      err.name = "TimeoutError";
      throw err;
    },
  });

  const gemini = new GeminiImageProvider({
    apiKey: "gm-test-key",
    fetchImpl: async (_url, init) => {
      const headers = init?.headers as Record<string, string>;
      assert.equal(headers["x-goog-api-key"], "gm-test-key");
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: "image/jpeg",
                      data: outputImg.toString("base64"),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    },
  });

  const provider = new FallbackImageProvider(byteplus, gemini);
  const result = await provider.generateRedesign({
    imageBuffer: srcBuf,
    usdaZone: "8b",
    spaceType: "backyard",
    styleSlug: "native-cottage",
    lowMaintenance: true,
    diyBudget: true,
  });

  assert.equal(result.provider, "gemini");
  assert.equal(result.model, "gemini-3.1-flash-image");
  assert.equal(result.costMicros, 101_000);
  assert.ok(result.imageBuffer.length > 0);
});

test("POST /api/renders 重复 idempotencyKey 幂等只建 1 条任务，绝不重复扣费或入队，且拦截伪造 sourceKey", async () => {
  const store = createInMemoryPipelineStore();
  const session = store.addUser("dup@example.com");
  const order = store.addOrder(session.userId, "start_999", 15);
  const deps = store.makeCreateRenderDeps();
  const key = `idem-${randomUUID()}`;
  const validSourceKey = `free/tmp/${randomUUID()}.jpg`;
  const validUploadToken = createUploadToken(validSourceKey);

  // 伪造他人 paid/ 前缀或缺失 uploadToken 必须返回 403 INVALID_SOURCE_KEY
  const forgedPrefixRes = await handleCreateRender(
    {
      idempotencyKey: `forged-${randomUUID()}`,
      sourceKey: `paid/other-user/secret.jpg`,
      uploadToken: validUploadToken,
      zipCode: "78704",
      spaceType: "backyard",
      styleSlug: "native-cottage",
    },
    session,
    deps
  );
  assert.equal(forgedPrefixRes.status, 403);
  assert.equal(forgedPrefixRes.body.code, "INVALID_SOURCE_KEY");

  const missingTokenRes = await handleCreateRender(
    {
      idempotencyKey: `notok-${randomUUID()}`,
      sourceKey: validSourceKey,
      zipCode: "78704",
      spaceType: "backyard",
      styleSlug: "native-cottage",
    },
    session,
    deps
  );
  assert.equal(missingTokenRes.status, 403);
  assert.equal(missingTokenRes.body.code, "INVALID_SOURCE_KEY");

  const first = await handleCreateRender(
    {
      idempotencyKey: key,
      sourceKey: validSourceKey,
      uploadToken: validUploadToken,
      zipCode: "78704",
      spaceType: "backyard",
      styleSlug: "native-cottage",
    },
    session,
    deps
  );

  const second = await handleCreateRender(
    {
      idempotencyKey: key,
      sourceKey: validSourceKey,
      uploadToken: validUploadToken,
      zipCode: "78704",
      spaceType: "backyard",
      styleSlug: "native-cottage",
    },
    session,
    deps
  );

  assert.equal(first.status, 202);
  assert.equal(second.status, 202);
  assert.equal(first.body.renderId, second.body.renderId);
  assert.equal(first.body.usdaZone, "8b");
  assert.equal(store.renders.size, 1, "重复提交只能生成 1 条任务");
  assert.equal(store.enqueuedIds.length, 1, "重复提交只能入队 1 次");
  assert.equal(order.designs_remaining, 14, "付费额度只应扣减 1 次");
});

test("分层日熔断：免费层超 $10/天 仅拦免费预览（503），绝不拦截付费用户（202）", async () => {
  const store = createInMemoryPipelineStore();
  // 模拟当日免费层已烧满 $10（10_000_000 微美元）
  store.ledger.freeCostMicros = 10_000_000;

  const freeSession = store.addUser("free-user@example.com");
  const paidSession = store.addUser("paid-user@example.com");
  const paidOrder = store.addOrder(paidSession.userId, "start_999", 15);
  const deps = store.makeCreateRenderDeps({ freeBudgetLimitMicros: 10_000_000 });
  const freeSrcKey = `free/tmp/${randomUUID()}.jpg`;
  const paidSrcKey = `free/tmp/${randomUUID()}.jpg`;

  const freeRes = await handleCreateRender(
    {
      idempotencyKey: `free-${randomUUID()}`,
      sourceKey: freeSrcKey,
      uploadToken: createUploadToken(freeSrcKey),
      zipCode: "78704",
      spaceType: "backyard",
      styleSlug: "native-cottage",
    },
    freeSession,
    deps
  );
  assert.equal(freeRes.status, 503);
  assert.equal(freeRes.body.code, "DAILY_BUDGET_CAP");
  assert.equal(store.users.get(freeSession.userId)?.free_preview_used, false);

  const paidRes = await handleCreateRender(
    {
      idempotencyKey: `paid-${randomUUID()}`,
      sourceKey: paidSrcKey,
      uploadToken: createUploadToken(paidSrcKey),
      zipCode: "78704",
      spaceType: "front_yard",
      styleSlug: "modern",
    },
    paidSession,
    deps
  );
  assert.equal(paidRes.status, 202, "付费用户绝不能被免费层日熔断拦截");
  assert.equal(paidOrder.designs_remaining, 14);
  assert.equal(store.enqueuedIds.length, 1);
});

test("GET /api/renders/[id] 强校验属主（跨用户 403）并按未付费/已付费分级返回签名 URL 与植物清单", async () => {
  const store = createInMemoryPipelineStore();
  const owner = store.addUser("owner@example.com");
  const intruder = store.addUser("intruder@example.com");

  const renderId = randomUUID();
  const baseRender: RenderRow = {
    id: renderId,
    user_id: owner.userId,
    order_id: null,
    idempotency_key: `idem-${renderId}`,
    is_free_preview: true,
    zip_code: "78704",
    usda_zone: "8b",
    space_type: "backyard",
    style_slug: "native-cottage",
    low_maintenance: true,
    diy_budget: true,
    showcase_opt_in: false,
    source_r2_key: `free/${owner.userId}/${renderId}_src.jpg`,
    preview_r2_key: `free/${owner.userId}/${renderId}_preview.jpg`,
    hd_r2_key: `free/${owner.userId}/${renderId}_hd.jpg`,
    pdf_r2_key: null,
    free_rerender_used: false,
    status: "succeeded",
    error_code: null,
    cost_micros: 30_000,
    expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(),
    deleted_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  store.renders.set(renderId, baseRender);

  const mockPlants = [
    { id: "p1", name: "Texas Sage" },
    { id: "p2", name: "Gulf Muhly" },
    { id: "p3", name: "Blackfoot Daisy" },
    { id: "p4", name: "Red Yucca" },
    { id: "p5", name: "Autumn Sage" },
  ];

  let currentOrderStatus: "paid" | "refunded" | null = null;
  const getDeps: GetRenderDeps = {
    async findRenderById(id) {
      const found = store.renders.get(id);
      return found ? { ...found, order_status: currentOrderStatus } : null;
    },
    async createSignedGetUrl(key, opts) {
      assert.equal(opts?.expiresInSec, 900, "R2 签名 URL 必须为 15 分钟（900s）短时链接");
      return `https://signed.r2.local/${key}${opts?.downloadFilename ? `?dl=${opts.downloadFilename}` : ""}`;
    },
    filterPlantsForZone() {
      return mockPlants;
    },
  };

  // 1. 跨用户访问 -> 403
  const forbidden = await handleGetRender(renderId, intruder, getDeps);
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.code, "FORBIDDEN");

  // 2. 属主未付费态 -> 768px 水印图 + 前 2 条植物 + hdDownloadUrl 为 null
  const freeView = await handleGetRender(renderId, owner, getDeps);
  assert.equal(freeView.status, 200);
  assert.equal(freeView.body.isUnlocked, false);
  assert.equal(freeView.body.hdDownloadUrl, null);
  assert.match(String(freeView.body.afterUrl), /_preview\.jpg$/);
  assert.equal((freeView.body.plants as unknown[]).length, 2);
  assert.equal(freeView.body.plantsTotal, 5);

  // 3. 属主已付费但订单已退款 -> 严禁再暴露高清下载 URL（堵死退款套利）
  baseRender.order_id = randomUUID();
  currentOrderStatus = "refunded";
  const refundedView = await handleGetRender(renderId, owner, getDeps);
  assert.equal(refundedView.status, 200);
  assert.equal(refundedView.body.isUnlocked, false);
  assert.equal(refundedView.body.hdDownloadUrl, null);
  assert.match(String(refundedView.body.afterUrl), /_preview\.jpg$/);

  // 4. 属主已付费且订单为 paid -> 2K 无水印图 + 下载 URL + 完整 5 条植物
  currentOrderStatus = "paid";
  const paidView = await handleGetRender(renderId, owner, getDeps);
  assert.equal(paidView.status, 200);
  assert.equal(paidView.body.isUnlocked, true);
  assert.match(String(paidView.body.afterUrl), /_hd\.jpg$/);
  assert.match(String(paidView.body.hdDownloadUrl), /_hd\.jpg\?dl=trueyard-native-cottage-zone-8b\.jpg$/);
  assert.equal((paidView.body.plants as unknown[]).length, 5);
});

test("Worker 成功流剥离 EXIF、静默重试 1 次后保存 2K + 768px 水印图并记账发邮件；连续失败自动退还免费与付费额度", async () => {
  const store = createInMemoryPipelineStore();
  const srcWithExif = await createTestJpegWithExif(1200, 900);
  const generated2k = await createTestJpegWithExif(2048, 1536);

  // 场景 A：第 1 次上游失败、静默重试第 2 次成功
  const okUser = store.addUser("retry-ok@example.com");
  const okDeps = store.makeCreateRenderDeps();
  const srcKey = `free/tmp/${randomUUID()}.jpg`;
  store.r2Objects.set(srcKey, srcWithExif);

  const createdOk = await handleCreateRender(
    {
      idempotencyKey: `idem-ok-${randomUUID()}`,
      sourceKey: srcKey,
      uploadToken: createUploadToken(srcKey),
      zipCode: "78704",
      spaceType: "backyard",
      styleSlug: "native-cottage",
    },
    okUser,
    okDeps
  );
  assert.equal(createdOk.status, 202);
  const okRenderId = String(createdOk.body.renderId);

  let attempts = 0;
  let seenExifInUpstream: Buffer | undefined;
  const flakyProvider: ImageProvider = {
    async generateRedesign(input) {
      attempts++;
      const meta = await sharp(input.imageBuffer).metadata();
      seenExifInUpstream = meta.exif;
      if (attempts === 1) {
        throw new ImageProviderError("UPSTREAM_TIMEOUT", "byteplus", "timeout on first try");
      }
      return {
        imageBuffer: generated2k,
        provider: "byteplus",
        model: "seedream-5-5-preview",
        costMicros: 30_000,
      };
    },
  };

  const workerRes = await processRenderJob(okRenderId, store.makeWorkerDeps(flakyProvider));
  assert.equal(workerRes.ok, true);
  assert.equal(workerRes.status, "succeeded");
  assert.equal(attempts, 2, "失败时应静默重试 1 次");
  assert.equal(seenExifInUpstream, undefined, "发送给上游的图片必须已剥离 EXIF");
  assert.equal(store.ledger.freeCostMicros, 30_000);
  assert.equal(store.emailsSent.length, 1);

  const succeededRow = store.renders.get(okRenderId)!;
  assert.equal(
    succeededRow.source_r2_key,
    `free/${okUser.userId}/${okRenderId}_src.jpg`,
    "Worker 必须将剥离 EXIF 后的源图写回隔离目录并更新 source_r2_key"
  );
  assert.equal(store.r2Objects.has(srcKey), false, "临时 free/tmp/ 原图应被清理");
  const storedCleanSrcMeta = await sharp(store.r2Objects.get(succeededRow.source_r2_key)!).metadata();
  assert.equal(storedCleanSrcMeta.exif, undefined, "写回 R2 的源图必须无 EXIF");
  assert.ok(succeededRow.hd_r2_key && store.r2Objects.has(succeededRow.hd_r2_key));
  assert.ok(succeededRow.preview_r2_key && store.r2Objects.has(succeededRow.preview_r2_key));
  const previewMeta = await sharp(store.r2Objects.get(succeededRow.preview_r2_key)!).metadata();
  assert.equal(previewMeta.width, 768);

  // 场景 B：免费预览上游连续超时 -> 自动退还 free_preview_used = false
  const failFreeUser = store.addUser("fail-free@example.com");
  const failFreeKey = `free/tmp/${randomUUID()}.jpg`;
  store.r2Objects.set(failFreeKey, srcWithExif);
  const createdFailFree = await handleCreateRender(
    {
      idempotencyKey: `idem-fail-free-${randomUUID()}`,
      sourceKey: failFreeKey,
      uploadToken: createUploadToken(failFreeKey),
      zipCode: "78704",
      spaceType: "patio",
      styleSlug: "japanese-zen",
    },
    failFreeUser,
    store.makeCreateRenderDeps()
  );
  assert.equal(createdFailFree.status, 202);
  assert.equal(store.users.get(failFreeUser.userId)?.free_preview_used, true);

  const alwaysTimeoutProvider: ImageProvider = {
    async generateRedesign() {
      throw new ImageProviderError("UPSTREAM_TIMEOUT", "byteplus", "raw stack secret-token-123");
    },
  };
  const failFreeId = String(createdFailFree.body.renderId);
  const failFreeWorker = await processRenderJob(
    failFreeId,
    store.makeWorkerDeps(alwaysTimeoutProvider)
  );
  assert.equal(failFreeWorker.ok, false);
  assert.equal(failFreeWorker.errorCode, "UPSTREAM_TIMEOUT");
  assert.equal(store.renders.get(failFreeId)?.error_code, "UPSTREAM_TIMEOUT");
  assert.equal(
    store.users.get(failFreeUser.userId)?.free_preview_used,
    false,
    "免费任务最终失败必须退还 free_preview_used"
  );

  // 场景 C：付费任务上游连续失败 -> 自动退还 orders.designs_remaining + 1
  const failPaidUser = store.addUser("fail-paid@example.com");
  const paidOrder = store.addOrder(failPaidUser.userId, "start_999", 10);
  const failPaidKey = `free/tmp/${randomUUID()}.jpg`;
  store.r2Objects.set(failPaidKey, srcWithExif);

  const createdFailPaid = await handleCreateRender(
    {
      idempotencyKey: `idem-fail-paid-${randomUUID()}`,
      sourceKey: failPaidKey,
      uploadToken: createUploadToken(failPaidKey),
      zipCode: "90210",
      spaceType: "garden",
      styleSlug: "mediterranean",
    },
    failPaidUser,
    store.makeCreateRenderDeps()
  );
  assert.equal(createdFailPaid.status, 202);
  assert.equal(paidOrder.designs_remaining, 9);

  const failPaidId = String(createdFailPaid.body.renderId);
  const failPaidWorker = await processRenderJob(
    failPaidId,
    store.makeWorkerDeps(alwaysTimeoutProvider)
  );
  assert.equal(failPaidWorker.ok, false);
  assert.equal(paidOrder.designs_remaining, 10, "付费任务最终失败必须原路退还 1 次额度");
});

test("POST /api/renders/[id]/rerender 仅已付费图可免费重跑 1 次且不扣订单额度", async () => {
  const store = createInMemoryPipelineStore();
  const user = store.addUser("rerender@example.com");
  const order = store.addOrder(user.userId, "start_999", 12);

  const paidRenderId = randomUUID();
  store.renders.set(paidRenderId, {
    id: paidRenderId,
    user_id: user.userId,
    order_id: order.id,
    idempotency_key: `orig-${paidRenderId}`,
    is_free_preview: false,
    zip_code: "78704",
    usda_zone: "8b",
    space_type: "backyard",
    style_slug: "native-cottage",
    low_maintenance: true,
    diy_budget: true,
    showcase_opt_in: false,
    source_r2_key: `paid/${user.userId}/src.jpg`,
    preview_r2_key: `paid/${user.userId}/p.jpg`,
    hd_r2_key: `paid/${user.userId}/hd.jpg`,
    pdf_r2_key: null,
    free_rerender_used: false,
    status: "succeeded",
    error_code: null,
    cost_micros: 30_000,
    expires_at: order.expires_at,
    deleted_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  const rerenderDeps: RerenderDeps = {
    async findRenderById(id) {
      const found = store.renders.get(id);
      if (!found) return null;
      const ord = found.order_id ? store.orders.get(found.order_id) : null;
      return { ...found, order_status: ord?.status ?? null };
    },
    async claimFreeRerenderAtomic(params) {
      const orig = store.renders.get(params.originalRenderId);
      if (!orig || orig.user_id !== params.userId || orig.deleted_at) {
        return { ok: false, reason: "NOT_FOUND" };
      }
      const ord = orig.order_id ? store.orders.get(orig.order_id) : null;
      if (!orig.order_id || ord?.status !== "paid") return { ok: false, reason: "UNLOCK_REQUIRED" };
      if (orig.free_rerender_used) return { ok: false, reason: "ALREADY_USED" };
      orig.free_rerender_used = true;
      const newId = randomUUID();
      store.renders.set(newId, {
        ...orig,
        id: newId,
        parent_render_id: orig.id,
        credit_charged: false,
        idempotency_key: params.newIdempotencyKey,
        status: "queued",
        free_rerender_used: true,
      });
      return { ok: true, newRenderId: newId, usdaZone: orig.usda_zone };
    },
    async enqueueRender(id) {
      store.enqueuedIds.push(id);
    },
    async rollbackRerenderOnQueueFailure() {},
  };

  // 若订单已退款，严禁允许免费偏移重跑
  order.status = "refunded";
  const blockedOnRefund = await handleRerender(paidRenderId, user, rerenderDeps);
  assert.equal(blockedOnRefund.status, 402);
  assert.equal(blockedOnRefund.body.code, "UNLOCK_REQUIRED");
  order.status = "paid";

  const first = await handleRerender(paidRenderId, user, rerenderDeps);
  assert.equal(first.status, 202);
  assert.equal(order.designs_remaining, 12, "免费偏移重跑绝不能扣减订单剩余次数");
  assert.equal(store.enqueuedIds.length, 1);

  const second = await handleRerender(paidRenderId, user, rerenderDeps);
  assert.equal(second.status, 409);
  assert.equal(second.body.code, "RERENDER_ALREADY_USED");

  // 偏移重跑任务失败时，绝不误加 orders.designs_remaining，而是回滚父记录 free_rerender_used = false
  const rerenderedId = String(first.body.renderId);
  const refunded = store.markRenderFailedAndRefundCredit(rerenderedId, "UPSTREAM_TIMEOUT");
  assert.equal(refunded, true);
  assert.equal(order.designs_remaining, 12, "rerender 失败绝不能误退付费次数");
  assert.equal(store.renders.get(paidRenderId)?.free_rerender_used, false, "rerender 失败应回滚父记录标记");
});

test("POST /api/renders/[id]/compare4 原子扣 4 次拆 4 条独立子任务，额度不足 4 拒绝不扣费且单张失败只退 1 次", async () => {
  const store = createInMemoryPipelineStore();
  const user = store.addUser("compare4@example.com");
  const completeOrder = store.addOrder(user.userId, "complete_1999", 3);

  const baseId = randomUUID();
  store.renders.set(baseId, {
    id: baseId,
    user_id: user.userId,
    order_id: completeOrder.id,
    idempotency_key: `base-${baseId}`,
    is_free_preview: false,
    zip_code: "78704",
    usda_zone: "8b",
    space_type: "backyard" as SpaceType,
    style_slug: "native-cottage",
    low_maintenance: true,
    diy_budget: true,
    showcase_opt_in: false,
    source_r2_key: `paid/${user.userId}/base.jpg`,
    preview_r2_key: null,
    hd_r2_key: null,
    pdf_r2_key: null,
    free_rerender_used: false,
    status: "succeeded",
    error_code: null,
    cost_micros: 30_000,
    expires_at: completeOrder.expires_at,
    deleted_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  let failSubTaskIndex = -1;
  let enqueueCallIndex = 0;

  const compareDeps: Compare4Deps = {
    async findRenderById(id) {
      return store.renders.get(id) ?? null;
    },
    async findCompleteOrderForUser(userId) {
      for (const o of store.orders.values()) {
        if (o.user_id === userId && o.plan_code === "complete_1999" && o.status === "paid") {
          return o;
        }
      }
      return null;
    },
    async createCompare4TasksAtomic(params) {
      const o = store.orders.get(params.orderId);
      if (!o || o.designs_remaining < 4) {
        return { ok: false, reason: "INSUFFICIENT_CREDITS" };
      }
      o.designs_remaining -= 4;
      const items: Array<{ renderId: string; styleSlug: string }> = [];
      for (let i = 0; i < 4; i++) {
        const subId = randomUUID();
        store.renders.set(subId, {
          ...params.original,
          id: subId,
          idempotency_key: params.idempotencyKeys[i],
          style_slug: params.styles[i],
          status: "queued",
          preview_r2_key: null,
          hd_r2_key: null,
        });
        items.push({ renderId: subId, styleSlug: params.styles[i] });
      }
      return { ok: true, designsRemaining: o.designs_remaining, items };
    },
    async enqueueRender(renderId) {
      const idx = enqueueCallIndex++;
      if (idx === failSubTaskIndex) {
        throw new Error("Single QStash publish failed");
      }
      store.enqueuedIds.push(renderId);
    },
    async refundSingleTask(renderId, errorCode) {
      return store.markRenderFailedAndRefundCredit(renderId, errorCode);
    },
  };

  // 1. 仅剩 3 次 -> 拒绝返回 402 且 0 扣费
  const insufficient = await handleCompare4(baseId, {}, user, compareDeps);
  assert.equal(insufficient.status, 402);
  assert.equal(insufficient.body.code, "INSUFFICIENT_CREDITS");
  assert.equal(completeOrder.designs_remaining, 3, "额度不足 4 时绝不能扣费");

  // 2. 充足额度（10 次）-> 原子扣 4 次并拆 4 条独立子任务，模拟第 2 条入队失败只退 1 次
  completeOrder.designs_remaining = 10;
  failSubTaskIndex = 1;
  enqueueCallIndex = 0;

  const okRes = await handleCompare4(
    baseId,
    { styles: ["modern-minimalist", "japanese-zen", "english-garden", "mediterranean-drought"] },
    user,
    compareDeps
  );
  assert.equal(okRes.status, 202);
  const renderIds = okRes.body.renderIds as string[];
  assert.equal(renderIds.length, 4);
  assert.equal(new Set(renderIds).size, 4, "4 条子任务必须拥有独立 renderId");
  assert.equal(completeOrder.designs_remaining, 7, "扣 4 次后单张失败应只退回 1 次（10 - 4 + 1 = 7）");
  assert.equal(okRes.body.designsRemaining, 7);

  // 3. 若原图仍在 free/ 前缀，compare4 必须先迁移至 paid/<uid>/<id>_src.jpg 再建 4 条子任务
  const copiedPairs: Array<{ src: string; dest: string }> = [];
  const freeBaseId = randomUUID();
  store.renders.set(freeBaseId, {
    ...store.renders.get(baseId)!,
    id: freeBaseId,
    source_r2_key: `free/${user.userId}/free_src.jpg`,
  });
  let capturedSourceKey = "";
  const freeCompareRes = await handleCompare4(
    freeBaseId,
    {},
    user,
    {
      ...compareDeps,
      copyObjectWithVerify: async (src, dest) => {
        copiedPairs.push({ src, dest });
        return { verified: true, contentLength: 1024 };
      },
      createCompare4TasksAtomic: async (params) => {
        capturedSourceKey = params.original.source_r2_key;
        return compareDeps.createCompare4TasksAtomic(params);
      },
    }
  );
  assert.equal(freeCompareRes.status, 202);
  assert.deepEqual(copiedPairs, [
    {
      src: `free/${user.userId}/free_src.jpg`,
      dest: `paid/${user.userId}/${freeBaseId}_src.jpg`,
    },
  ]);
  assert.equal(capturedSourceKey, `paid/${user.userId}/${freeBaseId}_src.jpg`);
});

test("QStash Worker 生产环境未配置签名密钥时 Fail-Closed 拒绝；Cron 删图跳过被引用的 key", async () => {
  const prevCurr = process.env.QSTASH_CURRENT_SIGNING_KEY;
  const prevNext = process.env.QSTASH_NEXT_SIGNING_KEY;
  const prevEnv = process.env.NODE_ENV;
  delete process.env.QSTASH_CURRENT_SIGNING_KEY;
  delete process.env.QSTASH_NEXT_SIGNING_KEY;
  try {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    const req = new Request("https://trueyardai.com/api/renders/worker", { method: "POST" });
    assert.equal(await verifyQStashSignatureIfConfigured(req, "{}"), false);
  } finally {
    if (prevCurr !== undefined) process.env.QSTASH_CURRENT_SIGNING_KEY = prevCurr;
    if (prevNext !== undefined) process.env.QSTASH_NEXT_SIGNING_KEY = prevNext;
    if (prevEnv === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
    else (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
  }

  // Cron 删图时跳过仍被其他活跃记录引用的 key 及 paid/ 前缀 key
  const deletedKeys: string[] = [];
  const sharedSrcKey = "free/tmp/shared-source.jpg";
  const cronRes = await handleReconcile({
    findStaleRenders: async () => [],
    markRenderFailedAndRefundCredit: async () => false,
    findExpiredUnpaidRenders: async () => [
      {
        id: randomUUID(),
        user_id: "u1",
        order_id: null,
        source_r2_key: sharedSrcKey,
        preview_r2_key: "free/u1/expired_preview.jpg",
        hd_r2_key: "paid/u2/never_delete.jpg",
        pdf_r2_key: null,
      },
    ],
    findReferencedKeys: async () => new Set([sharedSrcKey]),
    deleteR2Objects: async (keys) => {
      deletedKeys.push(...keys);
      return keys.length;
    },
    markRendersDeleted: async (ids) => ids.length,
  });
  assert.equal(cronRes.expiredRendersCleaned, 1);
  assert.deepEqual(deletedKeys, ["free/u1/expired_preview.jpg"]);
});

test("Cron reconcile：鉴权校验、5 分钟僵死任务退额，以及 DB 驱动清理严格只删无订单过期图", async () => {
  // 1. CRON_SECRET 校验
  const badReq = new Request("https://www.trueyard.app/api/cron/reconcile", {
    headers: { authorization: "Bearer wrong-secret" },
  });
  const goodReq = new Request("https://www.trueyard.app/api/cron/reconcile", {
    headers: { authorization: "Bearer top-secret-cron" },
  });
  assert.equal(verifyCronSecret(badReq, "top-secret-cron"), false);
  assert.equal(verifyCronSecret(goodReq, "top-secret-cron"), true);

  // 2. 僵死任务退额 + DB 驱动安全删图（确保带 order_id 的付费图即使误传入也不会被删）
  const store = createInMemoryPipelineStore();
  const user = store.addUser("cron@example.com");
  const order = store.addOrder(user.userId, "start_999", 5);

  const staleId = randomUUID();
  store.renders.set(staleId, {
    id: staleId,
    user_id: user.userId,
    order_id: order.id,
    idempotency_key: `stale-${staleId}`,
    is_free_preview: false,
    zip_code: "78704",
    usda_zone: "8b",
    space_type: "backyard",
    style_slug: "native-cottage",
    low_maintenance: true,
    diy_budget: true,
    showcase_opt_in: false,
    source_r2_key: `paid/${user.userId}/stale_src.jpg`,
    preview_r2_key: null,
    hd_r2_key: null,
    pdf_r2_key: null,
    free_rerender_used: false,
    status: "processing",
    error_code: null,
    cost_micros: 0,
    expires_at: order.expires_at,
    deleted_at: null,
    created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
    updated_at: new Date(Date.now() - 6 * 60_000).toISOString(),
  });

  const deletedR2Keys: string[] = [];
  const markedDeletedIds: string[] = [];
  const expiredFreeId = randomUUID();
  const paidProtectedId = randomUUID();

  const reconcileDeps: ReconcileDeps = {
    async findStaleRenders() {
      return [{ id: staleId }];
    },
    async markRenderFailedAndRefundCredit(renderId, errorCode) {
      return store.markRenderFailedAndRefundCredit(renderId, errorCode);
    },
    async findExpiredUnpaidRenders() {
      // 故意混入一条带 order_id 的记录，验证纵深防御逻辑不会误删付费图
      return [
        {
          id: expiredFreeId,
          order_id: null,
          source_r2_key: `free/${user.userId}/expired_src.jpg`,
          preview_r2_key: `free/${user.userId}/expired_preview.jpg`,
          hd_r2_key: `free/${user.userId}/expired_hd.jpg`,
          pdf_r2_key: null,
        },
        {
          id: paidProtectedId,
          order_id: order.id,
          source_r2_key: `paid/${user.userId}/protected_src.jpg`,
          preview_r2_key: `paid/${user.userId}/protected_preview.jpg`,
          hd_r2_key: `paid/${user.userId}/protected_hd.jpg`,
          pdf_r2_key: null,
        },
      ];
    },
    async deleteR2Objects(keys) {
      deletedR2Keys.push(...keys);
      return keys.length;
    },
    async markRendersDeleted(ids) {
      markedDeletedIds.push(...ids);
      return ids.length;
    },
  };

  const summary = await handleReconcile(reconcileDeps);
  assert.equal(summary.ok, true);
  assert.equal(summary.staleFound, 1);
  assert.equal(summary.staleRefunded, 1);
  assert.equal(order.designs_remaining, 6, "5 分钟僵死付费任务应自动退还 1 次额度");
  assert.equal(store.renders.get(staleId)?.status, "failed");
  assert.equal(store.renders.get(staleId)?.error_code, "WORKER_TIMEOUT");

  assert.equal(summary.expiredRendersCleaned, 1);
  assert.equal(summary.r2ObjectsDeleted, 3);
  assert.deepEqual(markedDeletedIds, [expiredFreeId]);
  assert.ok(
    deletedR2Keys.every((k) => k.startsWith("free/")),
    "DB 驱动清理绝不能误删任何带 order_id 的付费图"
  );
});
