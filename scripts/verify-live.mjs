#!/usr/bin/env node
// 发布前真实线上链路自检脚本（由 Agent 在交给用户验收前必须先跑绿，绝不让用户充当肉身探针）
// 用法：SITE_URL=https://trueyard.vercel.app node scripts/verify-live.mjs

const siteUrl = (process.env.SITE_URL || "https://trueyard.vercel.app").replace(/\/+$/, "");

async function checkJson(name, path, init, expectStatus, assertFn) {
  const res = await fetch(`${siteUrl}${path}`, {
    ...init,
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // 非 JSON 响应
  }
  if (res.status !== expectStatus) {
    throw new Error(`[${name}] 期望 HTTP ${expectStatus}，实际 ${res.status}：${text.slice(0, 200)}`);
  }
  if (assertFn) assertFn(json, text);
  console.log(`✅ ${name} (${res.status})`);
}

async function main() {
  console.log(`开始真实线上自检：${siteUrl}`);

  // 1. 真实数据库健康检查
  await checkJson("健康检查 /api/health", "/api/health", {}, 200, (j) => {
    if (!j?.ok || j?.db !== "ok") throw new Error("数据库健康检查未返回 ok");
  });

  // 2. 预签名上传接口真实签发
  await checkJson(
    "预签名上传 /api/upload-url (合法 12KB)",
    "/api/upload-url",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contentType: "image/jpeg", fileSize: 12345 }),
    },
    200,
    (j) => {
      if (!j?.uploadUrl || !j?.sourceKey || !j?.uploadToken) {
        throw new Error("缺少 uploadUrl / sourceKey / uploadToken");
      }
    }
  );

  // 3. 安全防刷边界（25MB 超限 + 一次性邮箱拦截）
  await checkJson(
    "防刷拦截 /api/upload-url (25MB)",
    "/api/upload-url",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contentType: "image/jpeg", fileSize: 25 * 1024 * 1024 }),
    },
    400,
    (j) => {
      if (j?.code !== "FILE_TOO_LARGE") throw new Error(`错误码不符: ${j?.code}`);
    }
  );

  await checkJson(
    "防刷拦截 /api/otp/send (一次性邮箱)",
    "/api/otp/send",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "bot@mailinator.com" }),
    },
    400,
    (j) => {
      if (j?.code !== "INVALID_EMAIL_DOMAIN") throw new Error(`错误码不符: ${j?.code}`);
    }
  );

  // 4. 鉴权与自定义 404
  await checkJson("未登录 /api/projects 返回 401", "/api/projects", {}, 401);
  await checkJson("未签名 /api/webhooks/waffo 返回 401", "/api/webhooks/waffo", { method: "POST", body: "{}" }, 401);
  await checkJson("自定义 404 页面", "/non-existent-verify-live-404", {}, 404, (_, text) => {
    if (!text.includes("Start Free Preview")) throw new Error("未渲染 TrueYard 自定义 404 页");
  });

  console.log("✅ 全部线上真实边界自检通过！");
}

main().catch((err) => {
  console.error("❌ 线上自检失败:", err instanceof Error ? err.message : err);
  process.exit(1);
});
