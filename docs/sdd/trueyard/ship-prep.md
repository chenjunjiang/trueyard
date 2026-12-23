# TrueYard 上线前就绪报告 (`ship-prep.md`)

> 检查时间：2026-12-23 · 适用市场：美国 C 端房主（CCPA / 隐私合规 + Waffo MoR 一次性收款）

---

## 1. 产品埋点覆盖表（Analytics Coverage）

> 架构约束：GA4 仅负责 `page_view` 自然搜索获客归因；PostHog Cloud 负责商业漏斗（严格开启 `maskAllInputs: true` + `.ph-no-capture` 房屋照片禁录屏），严禁双埋，严禁上传邮箱/照片 URL 等 PII。

| 漏斗环节 / 指标 | Event 名称 | 上报平台 | 触发位置 | 代码状态 | Staging 真跑状态 |
|---|---|---|---|---|---|
| 获客与页面访问（DAU/留存基线） | `page_view` | GA4 | `components/AnalyticsScripts.tsx` | ✅ 已接入 | ⏳ 待配 `NEXT_PUBLIC_GA_ID` 后实测 |
| 核心动作：房主上传庭院照片 | `photo_uploaded` | PostHog | `app/studio/page.tsx` | ✅ 已接入 | ⏳ 待配 `NEXT_PUBLIC_POSTHOG_KEY` 后实测 |
| Aha 时刻：免费 768px 预览就绪 | `free_preview_generated` | PostHog | `app/result/[id]/page.tsx` | ✅ 已接入 | ⏳ 待 Staging 实测 |
| 转化：发起一次性项目包结账 | `checkout_started` | PostHog | `app/result/[id]/page.tsx` | ✅ 已接入 | ⏳ 待 Staging 实测 |
| 北极星指标：付款解锁 2K 高清 | `payment_completed` | PostHog | `app/result/[id]/page.tsx` | ✅ 已接入 | ⏳ 待 Staging 实测 |
| 售后与风控：14 天 0 消耗退款 | `refund_requested` | PostHog | `app/projects/page.tsx` | ✅ 已接入 | ⏳ 待 Staging 实测 |

---

## 2. 隐私、支付与运维合规清单

| 检查项 | 状态 | 依据 / 落位 |
|---|---|---|
| 隐私政策页存在且披露收集数据、用途与第三方视觉处理方（不用于 AI 训练） | ✅ 代码完成 | `app/privacy/page.tsx` |
| 服务条款与非施工图免责声明（页面 + PDF 顶部双覆盖） | ✅ 代码完成 | `app/terms/page.tsx`、`app/api/pdf/[renderId]/route.ts` |
| 14 天 0 消耗自动秒退政策与自助入口 | ✅ 代码完成 | `app/refund/page.tsx`、`app/api/projects/refund/route.ts` |
| 房屋照片上传即剥离 EXIF / GPS 元数据并写回 R2 | ✅ 代码完成 | `lib/r2.ts`、`app/api/renders/worker/route.ts` |
| 全桶私有 R2 + 15 分钟短时签名 URL + 属主与 HMAC `uploadToken` 防越权 | ✅ 代码完成 | `lib/r2.ts`、`lib/auth.ts`、`app/api/renders/**` |
| 用户可输入 `DELETE` 一键永久删图与注销（保留匿名税务订单） | ✅ 代码完成 | `app/projects/page.tsx`、`app/api/projects/delete/route.ts` |
| PostHog 房屋照片与输入框严禁录屏（`.ph-no-capture` + `maskAllInputs`） | ✅ 代码完成 | `components/AnalyticsScripts.tsx`、`BeforeAfterSlider`、`/studio`、`/result/[id]`、`/projects` |
| Vercel Cron 5 分钟僵死任务退额 + DB 驱动 7 天过期删图调度 | ✅ 代码完成 | `vercel.json`、`app/api/cron/reconcile/route.ts` |
| SEO / GEO 基础设施（`/sitemap.xml`、`/robots.txt`、`/llms.txt`、JSON-LD） | ✅ 代码完成 | `app/sitemap.ts`、`app/robots.ts`、`app/llms.txt/route.ts` |

---

## 3. 上线前 P0 Blockers（外部环境配置与实测）

代码侧已无 P0 blocker，但以下 **外部生产环境配置与实跑项** 必须在切正式流量前逐项勾掉：

- [ ] **P0-ENV-1（数据库）**：在生产 Neon Postgres 配置 `DATABASE_URL` 并执行 `db/migrations/001_init.sql` 建表。
- [ ] **P0-ENV-2（对象存储 R2）**：创建 Cloudflare R2 私有桶，配置允许 `https://trueyardai.com` 的 CORS（支持 `PUT` 直传），并配置**仅针对 `free/tmp/` 前缀的 24h Lifecycle 自动删除规则**。
- [ ] **P0-ENV-3（支付 Waffo Pancake）**：在 Vercel 配置 `WAFFO_MERCHANT_ID`、`WAFFO_PRIVATE_KEY`、`WAFFO_PRODUCT_ID_START`、`WAFFO_PRODUCT_ID_COMPLETE`、`WAFFO_WEBHOOK_PUBLIC_KEY`，并在 Waffo 后台绑定 Webhook 地址 `https://trueyardai.com/api/webhooks/waffo`。
- [ ] **P0-ENV-4（生图、队列、邮件与防刷密钥）**：在 Vercel 配置 `SESSION_SECRET`、`CRON_SECRET`、`QSTASH_TOKEN` + Signing Keys、`BYTEPLUS_API_KEY`（海外节点）与/或 `GEMINI_API_KEY`、`RESEND_API_KEY`（验证 `trueyardai.com` SPF/DKIM）、`NEXT_PUBLIC_TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY`、`NEXT_PUBLIC_GA_ID`、`NEXT_PUBLIC_POSTHOG_KEY`。
- [ ] **P0-E2E-LIVE（Staging 真实全链路冒烟）**：部署到 Vercel Preview/Staging 后，使用真实邮箱和 Waffo 沙盒跑完 1 笔完整流程（上传真图 → 邮编 `78704` → 真收 OTP → 真生图 768px 水印 → Waffo 沙盒结账解锁 2K + 下 PDF → `DELETE` 真清 R2 验 404），并确认 PostHog 看板收到上述 5 个漏斗事件后，方可正式放量上线。
