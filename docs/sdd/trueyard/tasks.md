# TrueYard 原子开发任务清单 (`tasks.md`)

> source: docs/sdd/trueyard/spec.md · 遵循「单职责竖切 · 文件零重叠 · 精确完成判据 · 全覆盖 AC-001 ~ AC-009」
> 说明：核心难点 Spike 01（30 张真图保结构盲测）已于 2026-12-23 实测 86.7% 通过，无阻塞性批次 0；直接从批次 1 地基启动。

---

## File Structure Map（职责竖切边界）

```text
app/
├── globals.css                    # 原样引入 docs/sdd/trueyard/design/tokens.css
├── layout.tsx                     # Google Fonts (Fraunces + Plus Jakarta Sans) + GA4/PostHog(房屋图禁录屏)
├── page.tsx                       # 首页 /（单动作上传 + 自动演示 Before/After 滑块）
├── studio/page.tsx                # 工作台 /studio（邮编→USDA Zone + 缩略风格横滑 + 6格OTP + 吸底CTA）
├── result/[id]/page.tsx           # 结果页 /result/<id>（免费付费墙 / 高清解锁 / 加载 / 错误 / 空态）
├── pricing/page.tsx               # 定价页 /pricing（带选档参数跳 /studio）
├── projects/page.tsx              # 订单找回与隐私删除 /projects（DELETE 二次确认）
├── [slug]/page.tsx                # 空间与气候带程序化 SEO 落地页 + 2 个对比页
├── privacy/page.tsx               # 合规静态页 /privacy、/terms、/refund
├── llms.txt/route.ts              # GEO /llms.txt 与 robots.txt
└── api/
    ├── upload-url/route.ts        # R2 预签名上传 URL
    ├── otp/send/route.ts          # 邮箱 6 位码发送（Turnstile + 临时邮箱黑名单 + Gmail 别名归一化）
    ├── otp/verify/route.ts        # 6 位码核销 + HttpOnly Session
    ├── renders/route.ts           # 创建生图任务 + QStash 持久入队 + 分层日熔断
    ├── renders/worker/route.ts    # QStash 消费：剥 EXIF + ImageProvider 双通道 + sharp 水印 + 邮件通知
    ├── renders/[id]/route.ts      # 属主校验状态轮询 + 15 分钟短时签名 URL
    ├── renders/[id]/rerender/route.ts  # 付费图偏移免费重跑 1 次
    ├── renders/[id]/compare4/route.ts  # Complete 档 4 风格独立子任务并发
    ├── pdf/[renderId]/route.ts    # 代码级 USDA 植物 JSON + @react-pdf/renderer 1 页 PDF
    ├── checkout/route.ts          # Waffo Pancake 托管结账建单（参考 take_test）
    ├── webhooks/waffo/route.ts    # Waffo Webhook 验签 + 幂等入账 + R2 迁移保护
    ├── projects/refund/route.ts   # 14 天 0 消耗自动冻结 + Waffo Refund 秒退
    ├── projects/delete/route.ts   # DELETE 二次确认删 R2 照片与设计记录
    └── cron/reconcile/route.ts    # 每 5 分钟僵死任务巡检 + 每日 DB 驱动安全删图
lib/
├── db.ts                          # Neon Postgres (@neondatabase/serverless，复用 take_test 模式) 与原子事务封装
├── r2.ts                          # Cloudflare R2 私有桶 S3 客户端 + 短时签名 URL + sharp 剥 EXIF/水印
├── usda/zip-zones.json            # MIT 开源 waldoj/frostline 静态邮编→USDA Zone 映射
├── usda/plants.json               # 150 种北美适生庭院植物结构化数据集（无价格）
├── usda/filter.ts                 # 代码级邮编与气候带植物筛选函数（test-first）
├── image-provider.ts              # 可插拔生图适配层（主 BytePlus Seedream 5.5，备 Gemini 3.1/fal.ai）
├── waffo.ts                       # Waffo Pancake RSA 签名/结账/Webhook 封装（直接复用 take_test）
└── auth.ts                        # HttpOnly Session + Gmail 别名归一化 + 一次性邮箱黑名单
db/migrations/001_init.sql         # Neon Postgres 全部建表与 CHECK/UNIQUE 约束
```

---

## 批次 1 · 地基骨架（串行，1 人完成再分线）

- [x] **T1** `package.json`, `next.config.ts`, `db/migrations/001_init.sql`, `app/globals.css`, `app/layout.tsx`, `lib/db.ts`, `lib/r2.ts`, `.env.example` : 初始化 Next.js 16 + React 19 + git 仓库（100% 对齐 `take_test`），原样搬入 `docs/sdd/trueyard/design/tokens.css` 到 `app/globals.css`，落地 Neon Postgres 迁移与 R2 私有桶客户端 -> AC-001, AC-009
  - 判据：`npm run build` 退出码 0；`node ~/.gemini/config/skills/design-flow/scripts/check-design.mjs code app docs/sdd/trueyard/design/tokens.css` 退出码 0；Neon 迁移 SQL 校验 0 报错。

---

## 批次 2 · 后端核心引擎（3 条并行线 `[P]`，文件完全不相交）

- [x] **T2 [P]** `lib/usda/zip-zones.json`, `lib/usda/plants.json`, `lib/usda/filter.ts`, `app/api/pdf/[renderId]/route.ts`, `tests/usda-filter.test.ts` : 实现静态邮编查 USDA Zone、代码级植物筛选与 `@react-pdf/renderer` 1 页 PDF 导出（test-first） -> AC-002, AC-007
  - 判据：`npm test -- tests/usda-filter.test.ts` 全绿（输入 `78704` 返回 `8b`；输入 `55401` 返回 `4b` 且绝不含热带植物；PDF 不含任何美元造价且带非施工图声明）。

- [x] **T3 [P]** `lib/auth.ts`, `app/api/upload-url/route.ts`, `app/api/otp/send/route.ts`, `app/api/otp/verify/route.ts`, `tests/auth-upload.test.ts` : 实现 R2 直传预签名校验（≤20MB 白名单）、Turnstile + 一次性邮箱拦截 + Gmail `+alias` 归一化 + 6 位 OTP 核销（test-first） -> AC-001, AC-003
  - 判据：`npm test -- tests/auth-upload.test.ts` 全绿（25MB 文件返回 400 `FILE_TOO_LARGE`；`test@mailinator.com` 返回 400；`a+1@gmail.com` 与 `a@gmail.com` 归一化为同一账号；错误 OTP 返回 401）。

- [x] **T4 [P]** `lib/image-provider.ts`, `app/api/renders/route.ts`, `app/api/renders/worker/route.ts`, `app/api/renders/[id]/route.ts`, `app/api/renders/[id]/rerender/route.ts`, `app/api/renders/[id]/compare4/route.ts`, `app/api/cron/reconcile/route.ts`, `tests/renders-pipeline.test.ts` : 实现可插拔双通道 `ImageProvider`、上传剥 EXIF、QStash 持久异步生图、`sharp` 768px 轻水印、分层日熔断（仅熔免费层 $10/天）、属主校验轮询、偏移重跑、4 风格子任务与 5 分钟僵死巡检（test-first） -> AC-003, AC-004, AC-006
  - 判据：`npm test -- tests/renders-pipeline.test.ts` 全绿（重复 `idempotencyKey` 只建 1 条任务；免费超日 $10 熔断仅拦免费不拦付费；跨用户访问 `GET /api/renders/[id]` 返回 403/404；上游超时自动退还额度）。

---

## 批次 3 · 支付、隐私闭环与核心前端页（3 条并行线 `[P]`，依赖批次 2）

- [x] **T5 [P]** `lib/waffo.ts`, `app/api/checkout/route.ts`, `app/api/webhooks/waffo/route.ts`, `app/api/projects/refund/route.ts`, `app/api/projects/delete/route.ts`, `tests/waffo-privacy.test.ts` : 复用 `take_test` 经验接入 Waffo Pancake 一次性结账、Webhook 幂等入账 + R2 保护迁移、14 天 0 消耗自动秒退与 `DELETE` 二次确认永久删图（test-first） <- T1, T3, T4 -> AC-005, AC-009
  - 判据：`npm test -- tests/waffo-privacy.test.ts` 全绿（同一 Webhook 重放 2 次只入账 1 次；0 消耗退款成功冻结并调用退款；输入非 `DELETE` 拒绝删图，输入 `DELETE` 后 R2 图片清零且匿名订单保留）。

- [x] **T6 [P]** `app/page.tsx`, `app/studio/page.tsx`, `components/BeforeAfterSlider.tsx` : 严格按 `design/pages/index.html` 与 `studio.html` 落盘首页（单动作上传 + 自动演示/点按切换滑块 + 390px 首屏闭环）与工作台（邮编即时解析 + 横向缩略风格卡 + 6 格自动跳焦 OTP + 手机吸底栏） <- T1, T2, T3 -> AC-001, AC-002, AC-003
  - 判据：`check-design.mjs code app docs/sdd/trueyard/design/tokens.css` 退出码 0；390px 与 1440px 真浏览器截图与 `design/shots/index-*.png`、`studio-*.png` 并排核对无偏移溢出、0 控制台错误。

- [x] **T7 [P]** `app/result/[id]/page.tsx`, `app/pricing/page.tsx`, `app/projects/page.tsx`, `app/[slug]/page.tsx`, `app/privacy/page.tsx`, `app/llms.txt/route.ts` : 严格按 `design/pages/result*.html`、`pricing.html`、`projects.html`、`seo-zone.html`、`legal.html` 落盘结果页全 5 态（付费墙吸底条/高清解锁/加载/失败/空态）、定价选档页、订单隐私页、程序化气候带 SEO 落地页与 `/llms.txt` + `robots.txt` <- T1, T2, T4 -> AC-004, AC-005, AC-006, AC-007, AC-008, AC-009
  - 判据：`check-design.mjs code app docs/sdd/trueyard/design/tokens.css` 退出码 0；`/backyard-design-zone-8b` 与 `/llms.txt` 返回 200 且含独立 Title/JSON-LD；390px 与 1440px 截图与 `design/shots/` 并排核对通过。

---

## 批次 4 · 全链路集成冒烟与发布前验收（串行收尾）

- [x] **T8** `tests/e2e/smoke.spec.ts` : 端到端全链路真实冒烟（上传真图 → 邮编 `78704` → 6 位 OTP → 真实生图 768px 水印预览 → Waffo 沙盒结账解锁 2K 高清 + 下载 USDA PDF → `DELETE` 删图验 404） + 桌面/移动双视口浏览器零报错验收 <- T5, T6, T7 -> AC-001 ~ AC-009
  - 判据：后端全量单测 + `npm run build` + 真浏览器 E2E 全部退出码 0；所有 AC 覆盖率 100%。
