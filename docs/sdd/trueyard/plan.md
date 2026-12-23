# TrueYard 技术方案与执行计划 (`plan.md`)

> source: docs/sdd/trueyard/spec.md · 状态：Phase 1 技术方案已完成（待 Gate 1 确认后补全批次排期与 worktree 执行清单）

---

## 1. 核心动线逐站走查

| 站 | 谁在干活 | 传了什么 / 多大 | 要多久 | 会怎么坏 | 用户看到什么 |
|---|---|---|---|---|---|
| 1. 选图直传 | 浏览器 → `/api/upload-url` → Cloudflare R2 | 前端先压缩长边 ≤ 1600px JPEG（≤ 1.5MB）直传 R2 | 1–3s | 超 20MB / 非图片 / 断网 | 明确字段错误文案 + 重试按钮 |
| 2. 邮编与风格 | 浏览器 + 本地静态 `frostline` 邮编表 | 5 位美国邮编（几字节） | < 10ms | 非美邮编 / 查无记录 | 提示修正并提供手动选 Zone 3a–11b |
| 3. 邮箱 6 位码 | `/api/otp/send` → Turnstile + 一次性邮箱黑名单 + Resend | 邮箱 + 6 位码 | 1–2s | 临时邮箱 / 输错 5 次 / 限流 | 温和提示换常规邮箱或重发验证码 |
| 4. 异步生图 | `/api/renders` → `after()` → 海外 `ImageProvider` + `sharp` 水印 → R2 + Resend | 1.5MB 图 → 2K 图（~1.2MB）+ 768px 水印图（~120KB） | 20–35s（最坏 90s） | 上游超时 / 500 / 手机切后台 / 双击 | 进度页 + 告知锁屏也会发邮件；静默重试 1 次；失败不扣额度 + Retry |
| 5. 付费解锁 | `/api/checkout` → MoR 托管页 → `/api/webhooks/mor` | 订单事件 JSON | 2–5s | Webhook 重放 / 取消支付 | 幂等入账不重复发额度；取消安全回预览页 |
| 6. PDF & 4 风格 | `/api/pdf/[id]` (`@react-pdf/renderer`) / `compare4` | 4–6 条代码级 USDA 植物 JSON + 图片 | PDF < 2s；4 风格 ~35s | 重复点击 / 额度不足 4 | PDF 缓存复用；额度不足拦截不扣费 |

---

## 2. 四个核心难点（一句会失败的话）

### 难点 1：自动保结构图生图可能把房主门窗、木栅栏或车道画歪，或海外节点超预算
- **两条可行的路**：
  - 路 A（主选）：**BytePlus ModelArk 海外节点 `Seedream 5.5`（或 4.5）** — 已在 [Spike 01](file:///Users/chenjunjiang/workspace/abroad_pro/docs/sdd/trueyard/spikes/01-structure-preserving-render/README.md) 完成 30 张真实住宅图盲测，严格通过率 **86.7%（有效图 89.7%）**，2K 高清，成本 ≈ **$0.018–$0.04/张**。
  - 路 B（热备）：**Google Gemini Paid Tier `gemini-3.1-flash-image`** — 海外直连、Paid Tier 明确不拿用户输入训练，2K 约 **$0.101/张**（在 $0.15 红线内）。
- **保底笨办法**：通过统一 `ImageProvider` 适配层，若主节点不可用或海外开户未就绪，切环境变量即可无缝切至 Gemini Paid Tier 或 fal.ai `FLUX.1 Kontext`。
- **官方限制与真实坑**：
  - 火山引擎国内节点不可直接用于美国 C 端隐私合规承诺，上线美国前必须切海外合规节点（BytePlus ModelArk 或 Gemini Paid Tier）；
  - 特写无地面照（如 `#08`、`#11`）会导致模型拉远重画，前端需引导退后拍全院子；Prompt 需显式锁定 `gates` 与 `driveways`。

### 难点 2：20–35 秒长耗时生图在移动端切后台或 Serverless 实例回收时易断连吞额度
- **两条可行的路**：
  - 路 A（主选）：**Upstash QStash（HTTP 持久队列 + 自动重试 + 死信，免费 500 条/天）+ Vercel Fluid Compute (`maxDuration = 300s`) 消费接口 + 每 5 分钟 Vercel Cron 对账扫 `queued/processing > 5min` 僵死任务自动重试或退额度 + 前端指数退避轮询（3s→5s→8s）+ Resend 发就绪邮件**。4 风格对比拆为 4 条独立 `renders` 子任务，单张失败只退 1 次/重跑该张。
  - 路 B（升级）：高并发时平滑迁至 Inngest 或 Cloudflare Queues。
- **保底笨办法**：若 QStash 暂未就绪，开发期走本地同步 worker，上线前必接 QStash。
- **官方限制与真实坑**：Next.js `after()` 不保证在部署切换或实例回收时执行完，绝不能拿来跑已扣费任务；iOS Safari 切后台 15 秒挂起轮询，必须靠邮件救回。

### 难点 3：USDA 气候带植物清单既不能让 AI 胡编乱造，又不能在 Serverless 上跑重型无头浏览器生成 PDF
- **两条可行的路**：
  - 路 A（主选）：**打包 MIT 开源 [`waldoj/frostline`](https://github.com/waldoj/frostline) 静态邮编→USDA Zone 映射 JSON + 自建审核过的 150 种北美常见庭院植物 JSON（按 Zone 3a–11b、光照、耐旱、成熟尺寸结构化）+ 纯 Node 渲染 [`@react-pdf/renderer`](https://github.com/diegomura/react-pdf)（MIT，零 Chromium，冷启动 < 500ms）**。
  - 路 B（备选）：Playwright/Chromium HTML-to-PDF（包体 > 50MB、易超 Serverless 内存且冷启动慢，淘汰）。
- **保底笨办法**：提供前端 `@media print` 浏览器一键打印为 PDF。

### 难点 4：免费 1 张预览被脚本与 Gmail 别名白嫖刷爆 API 费用，且熔断不能误伤付费用户
- **两条可行的路**：
  - 路 A（主选）：**Cloudflare Turnstile（免费）+ 开源一次性邮箱域名黑名单 + 邮箱归一化剥离 Gmail `+alias` 与点号 + Supabase `abuse_guards`（IP/设备指纹限频）+ 分层熔断（`free_cost_micros` 达 $10/天立即停免费预览并发告警；付费层永不熔断，仅达阈值告警）**。
  - 路 B（升级）：引入 Upstash Redis 滑动窗口限流。
- **保底笨办法**：极端攻击时后台一键关闭免费预览，仅开放付费包。

---

## 3. 常规活默认方案（复用清单）

| 功能 | 选用项目 / 服务 | 链接 | 为什么是它 | 月成本量级 |
|---|---|---|---|---|
| 全栈框架 & 部署 | Next.js 16 (App Router) + React 19 + Vercel（对齐 `take_test`） | https://vercel.com | 原生 SSR 吃 SEO/GEO、Fluid Compute 300s、与 `take_test` 保持同一套栈 | $0（Hobby）→ $20（Pro） |
| 关系型数据库 | Neon Postgres (`@neondatabase/serverless`，对齐 `take_test`) | https://neon.tech | 强事务保额度原子扣减与 Webhook 幂等、复用 `take_test` 账号与 SQL 封装 | $0（Free）→ $19（Launch） |
| 对象存储与自动清理 | Cloudflare R2 | https://developers.cloudflare.com/r2/ | **永久 $0 出口流量费** + 原生 7d/180d Lifecycle 自动删 | $0（10GB 免费） |
| 图像处理与水印 | `sharp` (Apache-2.0) | https://github.com/lovell/sharp | 高性能 Node 原生缩放与轻水印合成 | $0 |
| 支付与全球税务 (MoR) | Waffo Pancake（托管结账，复用 `take_test` 接入经验） | https://pancake.waffo.ai/ | 代收全球税费、原生 Apple Pay/Google Pay/卡、支持退款与 Webhook 幂等 | 仅按成交抽成 |
| 事务邮件 (OTP/就绪/收据) | Resend | https://resend.com | 到达率高、SDK 极简、免费 3,000 封/月 | $0 → $20 |
| 获客与漏斗统计 | GA4 + PostHog Cloud | https://posthog.com | GA4 管获客，PostHog 管漏斗（禁双埋 + 房屋图元素禁录屏） | $0（免费档） |

---

## 4. Phase -1 Gates（反过度设计声明）
- **Simplicity**：全栈 100% 沿用 `take_test` 的 **Next.js 16 + React 19 + Neon Postgres + Resend + Waffo + Turnstile + GA4/PostHog + `node --test`**，仅增加 TrueYard 业务刚需的 Cloudflare R2（存 2K 照片）与 Upstash QStash（25s 异步生图持久队列），绝不维护多套技术栈。
- **Anti-Abstraction**：唯一抽象层是 `ImageProvider`（仅 1 个 `generateRedesign()` 方法，用于开发期火山方舟与上线期海外 BytePlus/Gemini 切换），其余全部直写。
- **Integration-First**：批次 1 先打通「上传 → 邮编 → 生图 → 768px 预览」最薄一条端到端主线，再叠加付费、PDF 与 SEO 矩阵。

---

## 5. 架构决策记录 (ADR)

### ADR-001 · 生图模型采用可插拔 `ImageProvider`（主 BytePlus Seedream 5.5，备 Gemini 3.1 Flash Image）
- **背景**：30 张真图实测 Seedream 5.5 保结构 86.7% 且单张仅 $0.018，但美国上线需满足海外数据合规与不训练承诺。
- **决策**：封装极简 `ImageProvider` 接口；本地/开发可用火山方舟，美国生产默认切换 BytePlus ModelArk 海外节点（或付费版 Gemini 3.1 Flash Image）。
- **后果**：单张成本可控在 $0.03–$0.10，毛利稳超 85%–90%，零厂商锁死。

### ADR-002 · 图片存储选 Cloudflare R2 私有桶 + DB 驱动安全清理 + 上传即剥 EXIF
- **背景**：AI 改图站出口流量大且涉及房屋隐私；若盲目开 R2 `free/` 7 天 Lifecycle，第 6.9 天付款遇 Webhook 延迟会被误删。
- **决策**：全桶私有（仅签发 15 分钟短时签名 URL）；上传后服务端 `sharp` 立即剥离 EXIF/GPS 元数据再发给视觉 API；砍掉 R2 盲目自动删，改由每日 Vercel Cron 查 Postgres（严格确认 `order_id IS NULL AND expires_at < now()`）再调用 R2 `DeleteObjects`。
- **后果**：出口流量费永久 $0，100% 杜绝误删刚付费用户的图片，且彻底防止未授权遍历。

### ADR-003 · 植物参考 PDF 采用代码筛选 USDA JSON + `@react-pdf/renderer`
- **背景**：AI 直接生成植物易跨气候带胡编，且 Serverless 跑 Chromium 易 OOM 超时。
- **决策**：静态打包 `waldoj/frostline` 邮编表 + 审核过的北美植物 JSON，由纯代码过滤后交 `@react-pdf/renderer` 生成 1 页 PDF 并缓存到 R2。
- **后果**：0 植物幻觉、0 造价估算风险、PDF 生成 < 2 秒。

---

## 6. 六维自检结论

| 维度 | 结论 | 一句理由 |
|---|---|---|
| 上线门槛 | ✅ 通过 | Vercel + Supabase + R2 + Resend 全托管，推代码即部署，零服务器/Nginx 运维 |
| 成本曲线 | ✅ 通过 | 零用户月成本 $0；1,000 日活估算生图+托管月费 ~$900，毛利 > 85%；R2 出口费永久 $0 |
| 体验与性能 | ✅ 通过 | 落地页静态化 + AVIF preload；生图全异步 `after()` + 轮询 + 邮件通知；PDF 缓存复用 |
| 稳定性 | ✅ 通过 | `ImageProvider` 可热切；Postgres 原子扣减 + 幂等 `idempotencyKey` + Webhook 幂等；失败自动重试 1 次不扣费 |
| 安全与防刷 | ✅ 通过 | 密钥全在服务端；每接口校验 `user_id` 归属防偷看房屋照；Turnstile + 临时邮箱黑名单 + IP/指纹限频 + 日 $20 熔断告警 |
| 数据与出错 | ✅ 通过 | Supabase 自动备份；R2 原生 7d/180d 自动清理 + `/projects` 二次确认删除；日熔断与生图失败率异常发邮件告警 |

---

## 对抗审查记录
- **独立审查者**：`Claude Code (glm-5.4)` fresh-context 独立对抗审查（task `9f70cf5b-3168-49b8-ad8c-58616419419f/task-950`，2026-12-23）
- **逐条挑刺与整改结论**：
  1. **[P0] `after()` 当持久队列会吞钱**：部署/实例回收会静默丢任务导致已扣额度永卡 `queued` → **已改**：换用 Upstash QStash 持久投递 + 每 5 分钟 Vercel Cron 僵死任务对账自动重试/退额度；4 风格拆 4 条独立子任务。
  2. **[P0] R2 `free/` 7 天盲目 Lifecycle 会误删刚付款用户的图**：遇 MoR Webhook 延迟时第 7 天直接删图不可恢复 → **已改**：砍掉 R2 盲目 Lifecycle，改以 Postgres 为唯一事实源，每日 Cron 校验无付费关联且过期才删 R2 对象。
  3. **[P1] 房屋照裸传 EXIF GPS 且缺双供应商热备**：住宅照含 GPS/门牌且单供应商封号会停服 → **已改**：上传后服务端 `sharp` 立即剥离 EXIF/GPS 元数据；`ImageProvider` 支持主 BytePlus Seedream + 备 Gemini 3.1/fal.ai 自动降级切换，并在 `/privacy` 披露处理方。
  4. **[P1] 全局日熔断误伤付费用户 + 2.5s 轮询放大账单 + Gmail 别名绕过**：刷子烧穿免费预算会停掉付费用户 → **已改**：熔断拆分为免费层（$10/天熔断+告警）与付费层（永不熔断，仅告警）；前端轮询改为 3s→5s→8s 指数退避；邮箱归一化剥离 Gmail `+alias`。
  5. **[P2] 私有桶与属主校验**：防止付费图被遍历爬取 → **已改**：R2 全桶私有 + 15 分钟短时签名 URL，`GET /api/renders/[id]` 强校验 `user_id` 属主。

---

## 7. 批次编排、关键路径与并行执行清单

- **并行档位**：**全自动**（Antigravity 支持并发 `invoke_subagent` + `workspace: "branch"` 隔离；注：当前目录尚未 `git init`，批次 1 地基 `T1` 执行 `git init` 并首次提交后，批次 2 与批次 3 自动进入 3 线并行）。
- **总计**：**4 批 · 8 个原子任务（T1–T8）**。
- **关键路径**：`T1 (地基) → T4 (异步生图引擎) → T7 (结果页与 SEO) → T8 (全链路 E2E 冒烟)`（共 4 步）。

### 批次 1 [串行地基]：`T1`
- 产出：初始化 Git + Next.js 15 骨架 + 原样搬入 `tokens.css` + Postgres 迁移 + R2 私有桶客户端。
- 批次 Gate：`npm run build` 绿 + `check-design.mjs code` 退出码 0 + 初始提交落盘，才开批次 2。

### 批次 2 [3 线并行 worktree]：`T2` / `T3` / `T4`（文件集合两两零交集）
- **线 A**：`../trueyard-usda-pdf` · 分支 `feat/usda-pdf`
  - 文件：`lib/usda/*`, `app/api/pdf/[renderId]/route.ts`, `tests/usda-filter.test.ts`
  - 任务：`T2` · 判据：`npm test -- tests/usda-filter.test.ts` 绿 · **合并顺序：第 1 位**（为前端提供静态邮编与植物类型）
- **线 B**：`../trueyard-auth-upload` · 分支 `feat/auth-upload`
  - 文件：`lib/auth.ts`, `app/api/upload-url/route.ts`, `app/api/otp/*`, `tests/auth-upload.test.ts`
  - 任务：`T3` · 判据：`npm test -- tests/auth-upload.test.ts` 绿 · **合并顺序：第 2 位**
- **线 C**：`../trueyard-render-engine` · 分支 `feat/render-engine`
  - 文件：`lib/image-provider.ts`, `app/api/renders/**`, `app/api/cron/reconcile/route.ts`, `tests/renders-pipeline.test.ts`
  - 任务：`T4` · 判据：`npm test -- tests/renders-pipeline.test.ts` 绿 · **合并顺序：第 3 位**
- 批次 Gate：3 线全绿按序合入主干并跑一遍精简待删清单，才开批次 3。

### 批次 3 [3 线并行 worktree]：`T5` / `T6` / `T7`（文件集合两两零交集）
- **线 A**：`../trueyard-waffo-privacy` · 分支 `feat/waffo-privacy`
  - 文件：`lib/waffo.ts`, `app/api/checkout/route.ts`, `app/api/webhooks/waffo/route.ts`, `app/api/projects/*`, `tests/waffo-privacy.test.ts`
  - 任务：`T5` · 判据：`npm test -- tests/waffo-privacy.test.ts` 绿 · **合并顺序：第 1 位**
- **线 B**：`../trueyard-ui-entry` · 分支 `feat/ui-entry`
  - 文件：`app/page.tsx`, `app/studio/page.tsx`, `components/BeforeAfterSlider.tsx`
  - 任务：`T6` · 判据：`check-design.mjs code` 退出码 0 + 390/1440 截图与 `design/shots/` 核对通过 · **合并顺序：第 2 位**
- **线 C**：`../trueyard-ui-result-seo` · 分支 `feat/ui-result-seo`
  - 文件：`app/result/[id]/page.tsx`, `app/pricing/page.tsx`, `app/projects/page.tsx`, `app/[slug]/page.tsx`, `app/privacy/page.tsx`, `app/llms.txt/route.ts`
  - 任务：`T7` · 判据：`check-design.mjs code` 退出码 0 + `/backyard-design-zone-8b` & `/llms.txt` 200 + 390/1440 截图核对通过 · **合并顺序：第 3 位**
- 批次 Gate：3 线全绿按序合入主干并跑待删清单，才开批次 4。

### 批次 4 [串行集成冒烟]：`T8`
- 产出：`tests/e2e/smoke.spec.ts` 真浏览器全链路冒烟（上传 → 邮编 → OTP → 真实生图 → Waffo 结账 → 2K 下载 & PDF → `DELETE` 删图验 404）。
- 最终交付 Gate：后端全量单测 + `npm run build` + 真浏览器 E2E 全绿，随后进入 `test-cases` + `run-tests` → `/code-review` → `smoke-check` → `/ship-prep`。

