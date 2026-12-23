# TrueYard 接口契约 (`contracts/api.md`)

> source: docs/sdd/trueyard/spec.md · 所有接口均为 Next.js App Router Route Handlers (`/api/*`)，除公开上传预签名与 Webhook 外均校验 HttpOnly Session Cookie。

---

## 1. `POST /api/upload-url`（获取 R2 照片直传预签名 URL · AC-001）
- **请求**：`{ "contentType": "image/jpeg" | "image/png" | "image/webp", "fileSize": 1240000 }`
- **校验**：`fileSize <= 20 * 1024 * 1024`；白名单 MIME。
- **200 响应**：`{ "uploadUrl": "https://...", "sourceKey": "free/tmp/<uuid>.jpg" }`
- **400 错误**：`{ "code": "FILE_TOO_LARGE", "message": "This photo is 25.4 MB. Please upload a JPG, PNG, or WebP under 20 MB." }`

## 2. `POST /api/otp/send` & `POST /api/otp/verify`（邮箱 6 位验证码 · AC-003）
- **`/api/otp/send` 请求**：`{ "email": "sarah@example.com", "turnstileToken": "..." }`
  - 校验 Turnstile token + 静默拦截一次性临时邮箱域名（服务端黑名单）+ IP 限频。
  - **200 响应**：`{ "ok": true, "expiresInSec": 600 }`
  - **400 错误**：`{ "code": "INVALID_EMAIL_DOMAIN", "message": "Please use a regular email address to receive your preview link." }`
- **`/api/otp/verify` 请求**：`{ "email": "sarah@example.com", "code": "482910" }`
  - **200 响应**：Set-Cookie `ty_session` (HttpOnly, Secure, SameSite=Lax)，返回 `{ "ok": true, "freePreviewUsed": false }`
  - **401 错误**：`{ "code": "INVALID_OR_EXPIRED_CODE", "message": "That code is invalid or expired. Tap Send Code for a new one." }`

## 3. `POST /api/renders`（创建生图任务 · AC-002, AC-003, AC-004）
- **请求**：
  ```json
  {
    "idempotencyKey": "uuid-v4",
    "sourceKey": "free/tmp/<uuid>.jpg",
    "zipCode": "78704",
    "manualZone": null,
    "spaceType": "backyard",
    "styleSlug": "native-cottage",
    "lowMaintenance": true,
    "diyBudget": true,
    "showcaseOptIn": false
  }
  ```
- **服务端执行**：
  1. 幂等查重 `idempotencyKey`（若已存在直接返回原 `renderId`）；
  2. 检查 `daily_cost_ledger` 未超日熔断上限（默认 `$20/day`）；
  3. 查静态 `frostline` 表解析 `zipCode -> usdaZone`；
  4. 判断使用免费 1 次机会（校验 `free_preview_used = false` + IP/指纹未超限）或原子扣减 `orders.designs_remaining` 1 次；
  5. 写入 `renders(status='queued')`，使用 Next.js `after()` 异步调用 `ImageProvider` 生成 2K 原图，用 `sharp` 生成 768px 轻水印预览图存 R2，更新状态为 `succeeded` 并通过 Resend 发「Preview Ready」邮件；
  6. 若生图失败，静默自动重试 1 次；仍失败则置 `failed` 并原路退还免费机会或付费次数。
- **202 响应**：`{ "renderId": "<uuid>", "status": "queued", "usdaZone": "8b" }`
- **402 错误（免费已用完）**：`{ "code": "FREE_PREVIEW_USED", "message": "Your free preview has been used. Unlock a one-time pack to generate more." }`
- **503 错误（日熔断触发）**：`{ "code": "DAILY_BUDGET_CAP", "message": "High demand today — please try again shortly." }`

## 4. `GET /api/renders/[id]`（轮询状态与拉取结果 · AC-004, AC-005）
- **鉴权**：校验 `render.user_id === session.userId`（防越权偷看他人房屋照片）。
- **200 响应**：
  - 未付费态：返回 `beforeUrl`（签名 URL）、`afterUrl`（768px 轻水印签名 URL）、`plants`（仅前 2 条完整 + 总数）、`isUnlocked: false`；
  - 已付费态：返回 `beforeUrl`、`afterUrl`（2K 无水印签名 URL）、`hdDownloadUrl`、完整 `plants`（4–6 条代码级 USDA 筛选结果，不含价格）、`isUnlocked: true`、`freeRerenderUsed`。
- **404 错误**：已删除或过期（7 天/180 天）。

## 5. `POST /api/renders/[id]/rerender` & `POST /api/renders/[id]/compare4`（付费重跑 & 4 风格板 · AC-004, AC-006）
- `rerender`：仅已付费图且 `free_rerender_used = false` 可调，免费重跑 1 次。
- `compare4`：仅 `complete_1999` 订单且 `designs_remaining >= 4` 可调，原子扣 4 次并并发生成 4 种风格。

## 6. `GET /api/pdf/[renderId]`（下载 USDA 植物参考清单 PDF · AC-007）
- **鉴权**：仅 `complete_1999` 订单归属用户可调。
- **逻辑**：若 `pdf_r2_key` 已存在直接返回缓存签名下载链接；否则用 `@react-pdf/renderer`（纯 Node、无浏览器）将 Before/After 图 + 代码筛出的 USDA 植物 JSON + 顶部非施工图声明拼装为 1 页 PDF 存 R2 后返回。

## 7. `POST /api/checkout` & `POST /api/webhooks/waffo`（Waffo Pancake 一次性结账与幂等入账 · AC-005）
- `checkout` 请求：`{ "planCode": "start_999" | "complete_1999", "renderId": "<uuid>" }` → 调用 **Waffo Pancake (`https://pancake.waffo.ai/`)** 创建一次性托管结账链接（参考 `take_test` 接入模式，预填用户已验证邮箱、支持 Apple Pay / Google Pay / Card）。
- `webhooks/waffo`：验签；按 `mor_order_id` 幂等插入 `orders`；若带 `renderId`，立即将该图由 `free/` 复制到 `paid/` 前缀并做 `HEAD` 校验后解锁 2K 高清与 180 天保留期，由 Resend 发送含订单号与 `/projects` 找回链接的收据邮件。

## 8. `POST /api/projects/refund` & `POST /api/projects/delete`（14 天 0 消耗自动秒退 & CCPA 删图 · AC-005, AC-009）
- `refund`：校验 `designs_remaining === designs_total` 且 14 天内 → 冻结额度并调用 MoR Refund API 自动全额退款 + 发邮件凭证。
- `delete`：校验请求体 `{ "confirmText": "DELETE" }` → 批量删除该用户在 R2 下所有 `free/<uid>/*` 和 `paid/<uid>/*` 文件、置 `renders.deleted_at = now()`、`users.deleted_at = now()`，保留匿名 `orders` 税务记录。
