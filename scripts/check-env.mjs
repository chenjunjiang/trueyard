#!/usr/bin/env node
// 上线前环境变量完整性自检脚本（不输出任何密钥明文）

const REQUIRED_PROD = [
  "NEXT_PUBLIC_SITE_URL",
  "DATABASE_URL",
  "SESSION_SECRET",
  "CRON_SECRET",
  "RESEND_API_KEY",
  "RESEND_FROM_EMAIL",
  "WAFFO_MERCHANT_ID",
  "WAFFO_PRIVATE_KEY",
  "WAFFO_PRODUCT_ID_START",
  "WAFFO_PRODUCT_ID_COMPLETE",
  "WAFFO_WEBHOOK_PUBLIC_KEY",
];

const RECOMMENDED = [
  "QSTASH_TOKEN",
  "QSTASH_CURRENT_SIGNING_KEY",
  "QSTASH_NEXT_SIGNING_KEY",
  "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
  "TURNSTILE_SECRET_KEY",
  "NEXT_PUBLIC_GA_ID",
  "NEXT_PUBLIC_POSTHOG_KEY",
];

const hasStorage = Boolean(
  process.env.BLOB_READ_WRITE_TOKEN?.trim() ||
    (process.env.R2_ENDPOINT?.trim() &&
      process.env.R2_ACCESS_KEY_ID?.trim() &&
      process.env.R2_SECRET_ACCESS_KEY?.trim() &&
      process.env.R2_BUCKET_NAME?.trim())
);
const hasImageProvider = Boolean(
  process.env.BYTEPLUS_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim()
);

const missingRequired = REQUIRED_PROD.filter((k) => !process.env[k]?.trim());
if (!hasStorage) {
  missingRequired.push("BLOB_READ_WRITE_TOKEN (or Cloudflare R2 keys)");
}
if (!hasImageProvider) {
  missingRequired.push("BYTEPLUS_API_KEY (or GEMINI_API_KEY)");
}
const missingRecommended = RECOMMENDED.filter((k) => !process.env[k]?.trim());

if (missingRequired.length > 0) {
  console.error(`❌ 缺少 ${missingRequired.length} 个生产必填环境变量：`);
  for (const k of missingRequired) console.error(`   - ${k}`);
} else {
  console.log("✅ 全部生产必填环境变量均已配置。");
}

if (missingRecommended.length > 0) {
  console.warn(`⚠️  缺少 ${missingRecommended.length} 个推荐环境变量（防刷/埋点）：`);
  for (const k of missingRecommended) console.warn(`   - ${k}`);
}

process.exit(missingRequired.length > 0 ? 1 : 0);
