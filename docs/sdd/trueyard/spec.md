# TrueYard (`trueyardai.com`) 产品需求与方案规格说明书（Spec v3 · 已过 30 张真图实测 + 融合 Stage 4/5/6 增长合规）

> 阶段：discover-spec（第一阶段 · WHAT / WHY / 页面与功能 / 跨切面 / 验收标准 / 可行性初判）
> 输入模式：模式 B · 复刻已验证 + 差异化（对标 `landscape-design.ai`、`genroom.io`、`neighborbrite.com`）
> 更新日期：2026-12-23 · Slug：`trueyard`

---

## 1. 背景与问题（WHY）

### 具体的用户与真实时刻
- **目标用户**：居住在美国郊区或独栋屋（Single-Family House）的普通房主（如 36 岁的 Austin 郊区房主 Sarah），准备翻新自家杂草丛生或光秃秃的后院/前院。
- **真实时刻**：周末用手机拍了 1–2 张自家院子照片，想快速对比几种符合当地气候、低维护的改造方向，用来和配偶达成共识或带给本地园艺师/苗圃沟通大致风格。
- **现在怎么凑合**：
  1. 找真人景观设计师：美国平均设计费高达 $4,200，仅为了看几个前期灵感方向花不起（来源：[痛点挖掘报告.html](file:///Users/chenjunjiang/workspace/abroad_pro/research/20261223_ai-landscape/痛点挖掘报告.html) `r11`）。
  2. 用免费 ChatGPT / Gemini 自己生图：来回折腾 30 轮 Prompt，每次只能出 1 张，而且频繁把房屋窗户画歪、把大门移到邻居家、把围栏直接抹掉（`r150`、`r333`）。
  3. 试现有 AI 庭院站：龙头 Neighborbrite 收 $24.99/月订阅、iScape 收年付订阅（一次性改院子收订阅极度劝退，`r6`、`r92`）；其他生图站没有按美国邮编过滤本地气候带植物，容易在北方院子画棕榈树（`r8`）。

---

## 2. 战略立项

- **核心赌注**：美国独栋屋房主愿意为「**自动保持房屋与围栏轮廓不变 + 按美国邮编匹配真实 USDA 气候带植物参考清单 + 低维护硬景选项**」支付 **$9.99 / $19.99 纯一次性项目包**；2027 春季先通过小额精准广告验证付费转化，再靠「空间 × 气候带 × 风格」程序化 SEO 矩阵在 2028 春季吃下首个完整自然搜索旺季。
- **最窄切入**：美国英语 Web 工具站（手机拍照上传优先），首版只打穿「后院 / 前院 / 露台 / 花园」四类室外庭院灵感与本地植物参考，坚决不做重交互手涂、不做造价估算、不做订阅。
- **护城河与复利**：
  1. 体验差异：自动建筑/围栏结构保持 + 免费 1 张低清带水印自家院子验真 + 基于真实 USDA 植物库代码筛选的气候带参考清单（防 AI 胡编植物）。
  2. 定价差异：极简两档纯一次性项目包（$9.99 / $19.99，绝无订阅），直击 Neighborbrite（$24.99/月）与 iScape 年付痛点。
  3. 分发复利：围绕「4 大空间 × 热门 USDA 气候带（Zone 5–9）× 经典风格」程序化铺设 SEO 落地页。
- **为什么现在**：2026 年底保结构图像编辑模型（如 BytePlus Seedream 4.5/5.5、FLUX.1 Kontext、Nano Banana）单张成本已压到 $0.03–$0.08，能以 85%–90% 毛利支撑 $9.99/$19.99 一次性买断包。
- **放弃阈值（Kill-Criteria）**：
  1. **写码前技术生死线**：30 张不同角度/光线的真实北美后院照片跑自动保结构图生图管线，如果“房屋门窗与围栏不走样且可用于灵感”合格率 **< 60%**，或单张可用图含重试成本 **> $0.15**，立即停工调优或放弃。
  2. **2027 春季商业生死线**：上线后用 $150–$200 Google Ads 打精准词（`ai landscape design` / `ai backyard design`），在 500 次精准点击内若 **访问 → 结账发起率 < 1%**，或实际支付退款率 **> 10%**，立即止损不继续加码。
- **写码前最便宜的证伪动作**：花 $3–$5 收集 30 张真实北美后院/前院照片，同场盲测候选图生图模型（Seedream 4.5/5.5、FLUX Kontext、Nano Banana），统计房屋围栏保持率与单张真实成本（1 天完成，零工程投入）。

### 关键判断表

| # | 关键判断 | 依据 | 出处 / 验证动作 |
|---|---|---|---|
| 1 | 美国存在高商业价值的 AI 庭院搜索需求，且新站可凭垂直页拿排名 | 查到的 | DataForSEO 美国实测 `ai landscape design` 月量 3,600（3–5 月峰值 8,100）、KD 16、CPC $6.38；SERP 实测 2026-07-31 注册的 `landscape-design.ai` 排第 1，见 [机会挖掘报告.html](file:///Users/chenjunjiang/workspace/abroad_pro/research/20261221_seo-niche-tools/机会挖掘报告.html)（2026-12-23 查） |
| 2 | 欧美房主对“改歪房屋围栏、不懂气候带、按月/年订阅”有集中不满 | 查到的 | 301 条 Reddit/TikTok/YouTube 清洗原话统计（失真/气候 29 条 533 赞、缺落地植物参考 17 条 95 赞、痛恨订阅 10 条），见 [痛点挖掘报告.html](file:///Users/chenjunjiang/workspace/abroad_pro/research/20261223_ai-landscape/痛点挖掘报告.html)（2026-12-23 查） |
| 3 | 同类纯 SEO 家装/庭院站不拍短视频可做到 16 万–28 万月访问并产生真实结账 | 查到的 | Similarweb 实测 `home-design.ai` 自然搜索占 71.3%、估月流水 $4.8k–$6.7k+；`genroom.io` 10 个月冲 16 万/月、非品牌词占 91%，见 [机会挖掘报告.html](file:///Users/chenjunjiang/workspace/abroad_pro/research/20261221_seo-niche-tools/机会挖掘报告.html)（2026-12-23 查） |
| 4 | “免费 1 张低清带水印试看 + 两档一次性包（$9.99/$19.99）”能在精准流量下跑出 ≥ 1% 结账转化 | 推断的 | 从 `r13`（实付 $19）、`r90`（认可 $30）、`r176`/`r181`（先看自家围栏不歪再一次性下单）推断；2027 春季用 $150–$200 Google Ads（500 点击）实测验证 |
| 5 | 自动保结构图生图管线（无手涂）能在 30 张真后院照上实现 ≥ 60% 合格率且单张 ≤ $0.15 | 查到的（已实测） | 2026-12-23 使用 `Doubao-Seedream-5.5` 完成 30 张真实住宅院子盲测，严格通过 **26/30 = 86.7%**（有效院子图 89.7%），2K 高清，单张 ≈ $0.018，平均耗时 23s，见 [eval_report.html](file:///Users/chenjunjiang/workspace/abroad_pro/research/20261223_ai-landscape/eval_30/eval_report.html) |
| 6 | 【已修正】原来以为“冬季视图 + 材料报价 PDF + Pro 商业权”能拉高客单，经 `glm-5.4` 交叉审核指出单照推不出尺寸/报价易引退款且 AI 图无可版权性，已全部砍掉，改为“真实 USDA 植物库代码筛选的灵感清单（不含价格）” | 推断的 | 来源：[glm54_spec_review.md](file:///Users/chenjunjiang/workspace/abroad_pro/docs/sdd/trueyard/glm54_spec_review.md)（2026-12-23 审）；上线后看 $19.99 档占比 ≥ 35% 即验证成立 |

---

## 3. 复刻范围（Mode B）

对标 `landscape-design.ai`、`genroom.io`、`neighborbrite.com`：
- **复刻 `landscape-design.ai`**：首屏直接可上传照片体验（免注册进入工作台）、按空间类型（Backyard / Front Yard / Patio / Garden）拆分独立 SEO 工具页、Before/After 拖动滑块。
- **复刻 `genroom.io`**：纯一次性项目包定价（无订阅）、清晰展示“竞品改歪房子 vs 本站保持建筑结构”对比、生成失败自动退还积分。
- **复刻 `neighborbrite.com`**：按美国邮编 USDA 气候带提供本地可存活植物参考清单。

## 差异化点
1. **自动房屋与围栏结构保持（对应痛点 B，`r181`、`r150`）**：无需用户手涂复杂遮罩，后台自动识别并约束原建筑轮廓，首张免费低清预览即可拖动滑块验真。
2. **代码级 USDA 真实植物库筛选，拒绝 AI 胡编植物与价格（对应痛点 B/D + `glm-5.4` 审核）**：输入 5 位美国邮编后，由代码从真实 USDA 气候带植物库筛选耐寒/耐旱/低维护本地植物（含俗名、拉丁学名、光照、成熟尺寸），LLM 仅负责排版整理，**严禁编造施工数量与造价**，全站与 PDF 醒目标注「Visual inspiration only — not a construction blueprint」。
3. **低维护硬景（Hardscape）开关 + 预算偏好引导（对应痛点 D，`r234`、`r61`）**：提供「Low-Maintenance Hardscape（碎石/铺装/少植物）」与「Budget-Friendly DIY vs. Full Upgrade」风格倾向选择，避免动不动生成 10 万美元豪宅泳池。
4. **极简两档纯一次性付费，彻底零订阅（对应痛点 E，`r6`、`r92`、`r176`）**：直击 Neighborbrite（$24.99/月）与 iScape 年付订阅痛点，只有 $9.99 与 $19.99 两档，买完即走，永不自动扣费。

---

## 4. 产品形态与分发（SEO + GEO）

- **产品形态**：公开响应式 Web 工具站（**Mobile Web 优先 + Desktop 适配**，依据：Similarweb 实测 `genroom.io` 移动端占 66%、`home-design.ai` 占 60%）。
- **分阶段获客策略（吸收 `glm-5.4` 现实节奏修正）**：
  - **阶段 1（2027 春季 · 测转化）**：用 $150–$200 Google Ads 精准词（`ai landscape design` / `ai backyard design`）在 500 点击内实测付费转化率，不等 6 个月沙盒期盲跑。
  - **阶段 2（2027 全年铺设 → 2028 春季首个完整自然旺季）**：靠纯 Google SEO 程序化落地页矩阵拿免费自然流量，不拍英文口播短视频、不碰耗精力的 Pinterest 日更。
- **SEO 页面与真实关键词簇（来自 2026-12-23 美国 DataForSEO 实测）**：
  - 首页 `/`：`ai landscape design`（月量 3,600，春季 8,100，KD 16，CPC $6.38）
  - 4 个核心空间工具页：`/ai-backyard-design`、`/ai-front-yard-design`、`/ai-patio-design`、`/ai-garden-design`
  - **程序化长尾矩阵（分批每批 10 页上线，每批 ≥ 5 条内链防薄内容）**：`/{space}-{zone}-ideas`（如 `/backyard-design-zone-8b`、`/front-yard-design-zone-7a`、`/low-maintenance-gravel-backyard`），用真实的 USDA 气候带原生植物库填充实用内容。
  - **2 个高转化竞品/方案对比页**：`/neighborbrite-alternative`（主打“一次性 $9.99/$19.99 vs 月付 $24.99”）、`/ai-landscape-design-vs-landscape-designer`（主打“$19.99 先定方向再找设计师省沟通费”）。
- **真实标题与 Meta 样例**：
  - 首页 Title：`TrueYard — AI Landscape Design That Keeps Your House & Fence Intact`
  - 首页 Meta Description：`Upload one photo of your yard and preview realistic backyard or front yard ideas tailored to your US ZIP code and USDA plant zone. Free 1st preview. One-time payment, zero subscriptions.`
- **GEO（AI 搜索引用优化）**：根目录提供诚实可读的 `/llms.txt`，`robots.txt` 显式放行 `Googlebot`、`OAI-SearchBot`、`PerplexityBot`，空间与气候带页面嵌入 FAQPage JSON-LD 结构化数据。

---

## 5. 品牌与产品体系

- **定位陈述**：面向准备翻新前后院的美国独栋屋房主，TrueYard 是坚持「保留原房屋围栏不走样 + 代码级 USDA 气候带原生植物参考 + 纯一次性买断无订阅」的庭院灵感工具；不卖虚假施工图、不靠月付套牢用户。
- **品牌名**：`TrueYard` [已确认]
- **声音与语气**：务实、克制、诚实（Grounded, practical, transparent）。明确告知用户本工具输出的是「可视化灵感与本地植物参考」，绝不夸大成施工蓝图或精确造价报价单。
- **系统主线**：`Your Real Photo → Structure-Intact Ideas → USDA Zone Plant Guide`

---

## 6. 页面与功能清单

### 核心动线（唯一主线 · 5 步）

1. 用户在首页或空间/气候带子页上传 1 张自家院子照片 → 屏上展示本地缩略图并展开参数区（对应 `AC-001`）。
2. 用户输入 5 位美国邮编（自动解析 USDA 气候带）、选择空间类型、风格（12 种）与「Low-Maintenance Hardscape」开关 → 点亮免费预览按钮（对应 `AC-002`）。
3. 匿名用户点击「Preview My Yard Free」，完成邮箱 6 位验证码校验（叠加 IP + 设备指纹 + 禁用一次性临时邮箱防刷）→ 20–45 秒后输出 1 张 **768px 低清 + 居中半透明斜纹水印**预览图与 Before/After 拖动滑块（对应 `AC-003`、`AC-004`）。
4. 用户拖动滑块确认房屋围栏未变形，在结果页查看真实样例参考后，选择两档一次性项目包之一（Start $9.99 / Complete $19.99）完成 MoR 结账 → 立即去除当前图水印、发放对应一次性积分、并向邮箱发送含订单号与永久找回链接的收据（对应 `AC-005`）。
5. 付费用户在结果页解锁高清原图下载，Complete 档用户一键触发「4 风格并排对比板」与「USDA 本地植物参考清单 PDF（无价格估算，附非施工图声明）」（对应 `AC-006`、`AC-007`）。

### 页面清单与状态覆盖

| 页面 | 功能清单与首版划分 | 六态覆盖（空 / 加载 / 成功 / 失败 / 未付费 / 并发重复） | 对应 AC |
|---|---|---|---|
| **1. 首页 (`/`)** | • **首版必须**：首屏即用上传区 + 邮编与风格快捷选 + 真实 Before/After 示例对比 + 3 步说明 + 两档一次性定价表 + 5 条真实 FAQ + 合规页脚<br>• **以后再说**：社区画廊、博客系统、多语言切换 | • 空：展示示例对比滑块与上传提示<br>• 加载：压缩上传进度条<br>• 成功：无缝进入 `/studio`<br>• 失败：超 20MB 或非法格式给出明确字段错误<br>• 未付费：首屏直接可用<br>• 并发：上传中禁用二次点击 | AC-001 |
| **2. 空间与气候带 SEO 子页** (`/ai-backyard-design` 等 4 页 + `/{space}-zone-{x}` 模板页) | • **首版必须**：复用首屏上传组件（预选空间/气候带）+ 对应 USDA 气候带真实原生植物简介 + 专属 FAQ + JSON-LD<br>• **以后再说**：室内/厨房垂直页、西语/法语子站 | 同首页工作台六态 | AC-001, AC-008 |
| **3. 庭院设计工作台 (`/studio`)** | • **首版必须**：照片预览 + 5 位美国邮编查 USDA 气候带 + 风格选择（12 种）+ 低维护硬景与预算倾向开关 + 可选勾选「允许匿名展示我的前后对比图（默认不勾选 opt-in）」+ 免费 1 张防刷闸门（邮箱验证码 + 禁用临时邮箱 + IP/指纹限频）<br>• **以后再说**：手涂局部遮罩、文字局部 Inpaint、多图上传 | • 空：未传图时引导上传或点 Try Sample Yard<br>• 加载：分阶段进度文案 + 锁定提交按钮<br>• 成功：跳至 `/result/<id>`<br>• 失败：生图超时/上游报错不扣额度并提示 Retry<br>• 未付费：免费 1 张用完后弹出两档一次性项目包窗<br>• 并发：按钮锁定 + 服务端任务幂等防重复生图 | AC-002, AC-003, AC-004 |
| **4. 结果与方案页 (`/result/<id>`)** | • **首版必须**：Before/After 拖动滑块（免费为 768px + 中心斜纹水印；付费为高清无水印）+ 付费后「建筑偏移退 1 次重跑」按钮 + Complete 档解锁「4 风格并排对比板」与「USDA 本地植物参考清单 PDF（无价格估算）」+ 顶部非施工图声明 + **付费墙 5 件套**（主角为自家高清无水印大图解锁；配菜 USDA 植物清单前 2 行可见其余渐隐加锁图标；带用户邮编钩子；CTA 按钮直写 `$19.99 One-Time`；3 条减顾虑提示；公开低清样例链接）<br>• **以后再说**：冬季四季视图、3D 漫游、施工报价估算 | • 空：无效/已过期 ID 返回 404 引导回首页<br>• 加载：4 风格对比或 PDF 生成中显示按钮进度<br>• 成功：高清下载 + 可打印植物清单 PDF<br>• 失败：失败不扣额度并支持重试<br>• 未付费：768px 水印预览图 + 付费墙 5 件套<br>• 并发：已生成 PDF 直接复用缓存不重复扣费 | AC-004, AC-006, AC-007 |
| **5. 定价与结账页 (`/pricing`)** | • **首版必须**：极简两档一次性项目包（Start $9.99 / Complete $19.99）+ 明确退款规则（14 天未使用全额退，已消耗不退）+ MoR 托管结账<br>• **以后再说**：Pro 商业档、团队套餐 | • 默认：高亮推荐 Complete ($19.99)<br>• 加载：建单中禁双击<br>• 成功：解锁结果页并邮件发订单找回链接<br>• 失败：取消支付安全回原结果页，原图不丢<br>• 并发：Webhook 幂等防重复发积分 | AC-005 |
| **6. 订单找回与隐私管理页 (`/projects`)** | • **首版必须**：邮箱验证码免密登录找回历史订单、剩余积分、重新下载高清图与 PDF、一键永久删除全部上传照片与记录（CCPA/GDPR）<br>• **以后再说**：多设备协作分享 | • 空：提示无记录引导创建<br>• 加载：骨架屏<br>• 失败：重试提示<br>• 未登录：邮箱验证码找回框 | AC-003, AC-009 |
| **7. 合规静态页** (`/privacy`, `/terms`, `/refund`) | • **首版必须**：隐私政策（明示免费图 7 天删、付费图 180 天删、API 不用于模型训练、随时一键删）、使用条款（明示灵感参考非施工图与非版权担保）、退款政策（14 天未使用全额退） | 静态可达 | AC-009 |

---

## 7. 首页内容清单

| 项 | 真实页面文案与内容（直接交付设计，不写布局） |
|---|---|
| **一句话介绍** | Preview realistic backyard and front yard redesigns from one photo — keeping your house and fence intact, with a USDA zone plant guide. One-time pricing, zero subscriptions. |
| **主按钮** | `Preview My Yard Free`（已选照片直接进入 `/studio`；未选照片立即触发本地选图） |
| **首屏即用入口（工具形态附加项）** | 首屏内置上传框（`Drop 1 yard photo (JPG, PNG, WebP · up to 20MB)`）+ 5 位美国邮编框（占位 `e.g. 78704`）+ 风格快捷单选（Modern / Native Cottage / Low-Maintenance Gravel / Desert）+ `Preview My Yard Free` 按钮。 |
| **真实样例** | `[ILLUSTRATIVE-EXAMPLE: Austin, TX (ZIP 78704 · USDA Zone 8b · Low-Maintenance Hardscape) — Before: Patchy backyard lawn with cedar privacy fence and brick patio wall → After: Same brick wall & cedar fence intact; decomposed granite seating patio, curved limestone border, drought-tolerant planting beds. USDA Zone 8b Plant Guide (Inspiration Only): 1) Texas Sage (Leucophyllum frutescens · Full Sun · 4–5 ft), 2) Gulf Muhly Grass (Muhlenbergia capillaris · Full Sun · 3 ft), 3) Red Yucca (Hesperaloe parviflora · Full Sun · 3–4 ft) | 待用 30 张实测真图替换]` |
| **怎么用** | 1. **Upload 1 photo & your US ZIP code** — We detect your USDA hardiness zone and lock your house & fence structure automatically.<br>2. **Check 1 free watermarked preview** — Drag the before/after slider on your own yard before paying anything.<br>3. **Unlock your one-time pack** — Download HD watermark-free designs, compare 4 styles side by side, and get a USDA Zone Plant Reference PDF. |
| **凭什么信你** | 没有（首版未积累真实用户评价与数量，绝不编造；靠「免费先看 1 张自家院子前后滑块对比，房子不歪再买单」建立信任）。 |
| **最大的担心** | **Worried AI will redraw your house or trap you in a monthly subscription?** We preserve your house and fence structure automatically, let you inspect 1 free preview first, and only charge a **single one-time fee** — never a subscription. Your uploaded photos are never used to train AI models and auto-delete after 7 days (free) or 180 days (paid). |
| **价格** | **Free Preview ($0 USD)**：1 watermarked 768px preview of your own yard + Before/After slider（需真实邮箱验证码防刷）<br>**Start Pack ($9.99 USD, one-time)**：15 HD watermark-free designs（180 天有效，无订阅）<br>**Complete Yard Plan ($19.99 USD, one-time · Most Popular)**：40 HD watermark-free designs + 4-Style Side-by-Side Comparison + Multi-Angle Support + Downloadable USDA Zone Plant Reference PDF（含学名、光照与成熟尺寸，不含造价估算，仅供灵感参考）。 |
| **常见问题** | 1. **Is this a subscription?** No. Every pack is a single one-time USD payment. We never auto-renew.<br>2. **Will it move my house, windows, or fence?** Our pipeline is tuned to keep existing structures intact. You get 1 free preview on your own yard to verify before buying; paid users can report structural drift for a 1-credit refund.<br>3. **Are the plant suggestions accurate for my climate?** Yes. Your 5-digit US ZIP code maps to your official USDA Hardiness Zone, and our plant list is filtered by code from a real USDA zone dataset — not guessed by AI.<br>4. **Is this a construction blueprint or contractor quote?** No. TrueYard provides visual inspiration and a regional plant reference guide. Always consult a licensed landscaper for grading, drainage, permits, and accurate local pricing.<br>5. **What is your refund & privacy policy?** Unused paid packs (0 credits spent) get a full refund within 14 days. Photos are never used to train models and can be deleted anytime from `/projects`. |
| **页脚** | 隐私政策 (`/privacy`) · 使用条款 (`/terms`) · 14 天退款政策 (`/refund`) · 订单找回 (`/projects`) · 联系方式：`support@trueyardai.com` · © 2026 TrueYard |

---

## 8. 交给设计的输入

| 项 | 决定 |
|---|---|
| 名字 | TrueYard [已确认] |
| 域名 | `trueyardai.com` · 2026-12-23 查 Verisign RDAP 返回 404，可注册，用户尚未购买（以注册商结账页为准） |
| 撞名 | 2026-12-23 搜 `"TrueYard" landscape design` 与 `"TrueYard" yard app` 前两页，无同名同类产品（商用前建议再查 USPTO 商标库） |
| 首发语言 | 英语（美式英语 en-US） |
| 主要设备 | 手机优先（Mobile Web，同步适配电脑端 Desktop） |

### 关键页 1 · 首页 (`/`)
- 标题：`Redesign Your Yard From One Photo — Without Moving Your House or Fence`
- 主按钮：`Preview My Yard Free`
- 样例：`[ILLUSTRATIVE-EXAMPLE: Austin TX 78704 (Zone 8b) Backyard Before/After Slider + "Low-Maintenance Gravel · One-Time Payment, Zero Subscriptions" | 待真图实测替换]`

### 关键页 2 · 庭院设计工作台 (`/studio`)
- 标题：`Set Your Yard Details`
- 主按钮：`Generate My Free Preview`
- 样例：`ZIP: 78704 → Detected: USDA Zone 8b (Austin, TX) · Space: Backyard · Style: Low-Maintenance Gravel · Inspiration Only · Auto Structure Lock: On`

### 关键页 3 · 结果与方案页 (`/result/<id>`)
- 标题：`Your Backyard Ideas · Zone 8b (78704)`
- 主按钮：未付费态 `Unlock 40 HD Designs + Plant Guide ($19.99 One-Time)`；已付费态 `Download USDA Plant Guide PDF`
- 样例：`USDA Zone 8b Plant Guide (Visual Inspiration Only — Not a Construction Plan): 1) Texas Sage (Leucophyllum frutescens) · Full Sun · Mature 4–5 ft; 2) Gulf Muhly Grass (Muhlenbergia capillaris) · Full Sun · Mature 3 ft; 3) Red Yucca (Hesperaloe parviflora) · Full Sun · Mature 3–4 ft.`

---

## 9. 跨切面决策

| 决策项 | 决定与理由 | 状态 |
|---|---|---|
| **多语言 / i18n** | 首版只做美式英语（en-US），代码预留 i18n 键；跑通首单后再扩西/法语。理由：聚焦美国春季验证，不拖慢首版上线。 | `[已确认]` |
| **平台** | 响应式 Web（Mobile Web 优先 + Desktop 适配），不做原生 App。理由：承接搜索与广告落地零下载摩擦。 | `[已确认]` |
| **账号、防刷与订单找回** | 匿名上传配置；免费 1 张预览须过**真实邮箱验证码（黑名单拦截一次性临时邮箱域名）+ IP 限频 + 设备指纹限频**；取消免费档二次重跑；支付后邮件发专属订单找回链接，`/projects` 支持邮箱验证码随时找回历史方案。 | `[已确认]` |
| **支付、税务与退款规则** | 海外 Merchant-of-Record（**Waffo Pancake**, `https://pancake.waffo.ai/`，复用 `take_test` 接入经验）代收全球税费；仅保留两档 USD 一次性项目包（$9.99 / $19.99），绝不做订阅；对外 UI 统一使用 **`One-Time Purchase · 15 / 40 HD Designs`**（避免 credits 引发订阅联想），仅在 `/terms` 法律条款内定义为 `Service Credits`；**14 天内 0 消耗订单支持自助一键全自动秒退**（防人工慢退导致信用卡 Chargeback 拒付），已消耗争议单走人工客服审核；生图失败或付费结构偏移自动退还 1 次额度。 | `[已确认]` |
| **隐私、数据保留与 AI 供应商合规** | 遵循 CCPA/GDPR：房屋照+邮编属可识别住址数据，强制写明保留期（**免费未付费 7 天自动永久删除；付费项目 180 天自动删除**）与 `/projects` 一键立即删除；强制选用**明确不拿 API 输入训练模型**的海外数据中心视觉 API（如 BytePlus ModelArk 海外节点 / FLUX / Gemini 企业通道）；展示用户案例采用**默认不勾选的显式 opt-in**；全站不宣称“精准施工造价”与“AI 商业版权”。 | `[已确认]` |
| **可访问性 (a11y)** | 语义化 HTML、键盘可达滑块与表单、对比度 ≥ 4.5:1。 | `[已确认]` |
| **分析、后台监控与成本熔断** | **GA4（仅获客流量）+ GSC + PostHog Cloud（仅产品漏斗，禁双份埋点，且强制对用户房屋照片开启遮罩/禁录屏）**，埋点 5 个生死漏斗：`photo_uploaded` → `free_preview_generated` → `checkout_started` → `payment_completed` → `refund_requested`；配极简 4 页 `/admin` 内部看板（`ADMIN_EMAILS` 强鉴权 Fail-Closed + `noindex`）并设**每日生图 API 费用熔断上限（如 $20/天）+ 邮件/Webhook 实时告警**，严禁静默停服。 | `[已确认]` |

---

## 10. 验收标准（AC）

### AC-001 · 照片上传校验与首屏进入 (P0)
- **起始条件**：用户处于首页 `/` 或任意空间/气候带 SEO 子页，未登录。
- **触发**：用户拖放或选择 1 张本地图片文件。
- **预期产出**：`WHEN` 用户上传 JPG、PNG 或 WebP 且 ≤ 20MB 的图片，`THE SYSTEM SHALL` 在 3 秒内展示本地缩略图预览并进入工作台参数区；`IF` 格式不符或超 20MB，`THEN THE SYSTEM SHALL` 拒绝上传并展示明确字段错误。
- **禁止副作用**：用户点击生成前不得调用付费生图 API，不得强制登录拦截选图。
- **验证方法**：分别上传 2MB JPG、25MB JPG、PDF，断言合法文件正常预览且无生图请求，非法文件返回字段错误。
- **示例**：上传 25MB 文件返回文案 = `"This photo is 25.4 MB. Please upload a JPG, PNG, or WebP under 20 MB."`
- **优先级**：P0

### AC-002 · 美国邮编自动匹配 USDA 气候带 (P0)
- **起始条件**：用户已在 `/studio` 上传 1 张有效院子照片。
- **触发**：用户输入 5 位美国邮编并选择风格与低维护硬景偏好。
- **预期产出**：`WHEN` 输入有效 5 位美国邮编，`THE SYSTEM SHALL` 通过本地静态邮编表解析并展示 USDA Hardiness Zone（如 `Zone 8b`）；`IF` 邮编无效，`THEN THE SYSTEM SHALL` 提示修正并允许手动选择 Zone 3a–11b。
- **禁止副作用**：邮编查询不得阻断生成流程。
- **验证方法**：输入 `78704` 断言返回 `Zone 8b`；输入 `00000` 断言提示错误并可手动选 Zone。
- **示例**：输入 `78704` 后屏上显示 = `"ZIP 78704 · USDA Zone 8b (Austin, TX) — Plant guide filtered for local hardiness."`
- **优先级**：P0

### AC-003 · 免费 1 张防刷闸门与强水印预览 (P0)
- **起始条件**：未付费匿名用户在 `/studio` 点击「Preview My Yard Free」。
- **触发**：用户提交邮箱并输入 6 位验证码。
- **预期产出**：`IF` 邮箱属于一次性临时邮箱黑名单，或同一邮箱/IP/设备指纹已用完 1 次免费预览，`THEN THE SYSTEM SHALL` 拒绝免费生成并引导至一次性项目包；`IF` 校验通过，`THEN THE SYSTEM SHALL` 生成 1 张 **最长边 ≤ 768px 且叠加居中半透明斜纹水印** 的预览图并跳转 `/result/<id>`；`WHILE` 生成中，`THE SYSTEM SHALL` 锁定提交按钮并按任务幂等防重复触发。
- **禁止副作用**：不得允许免费用户触发二次“免费重跑”；生图超时或上游失败时不得扣除免费机会。
- **验证方法**：用一次性临时邮箱（如 `test@mailinator.com`）请求断言拦截；用正常邮箱连续双击提交断言仅 1 次生图且输出图分辨率 ≤ 768px 带水印；完成后再试断言弹出付费窗。
- **示例**：临时邮箱拦截文案 = `"Please use a regular email address (disposable email domains aren't supported for free previews)."`
- **优先级**：P0

### AC-004 · 自动保结构生成与付费偏移退积分 (P0)
- **起始条件**：用户提交庭院照片、空间类型、风格、低维护硬景开关与 USDA 气候带。
- **触发**：服务端调用海外合规节点保结构图生图 API。
- **预期产出**：`WHEN` 生成成功，`THE SYSTEM SHALL` 在 `/result/<id>` 展示 Before/After 拖动滑块；`WHEN` 已付费用户点击「Structure drifted? Report & refund 1 credit」（每张原图限 1 次），`THE SYSTEM SHALL` 自动退还 1 积分并记录 `structure_drift_reported` 埋点。
- **禁止副作用**：上游报错或超时时不得扣除积分，也不得泄露第三方 API 原始错误堆栈。
- **验证方法**：模拟上游 500 超时断言余额不变且显示可重试提示；付费图点击偏移反馈断言积分 +1 且同一图二次点击被拒绝。
- **示例**：超时恢复提示 = `"Render timed out — no credit was used. Tap Retry to try again."`
- **优先级**：P0

### AC-005 · 两档一次性支付、订单找回与退款边界 (P0)
- **起始条件**：用户在 `/result/<id>` 或 `/pricing` 选择 Start ($9.99) 或 Complete ($19.99)。
- **触发**：完成 MoR 托管结账并收到支付成功 Webhook。
- **预期产出**：`WHEN` Webhook 验签通过，`THE SYSTEM SHALL` 一次性入账对应积分（15 或 40，180 天有效），瞬间移除当前结果页水印并解锁高清原图，同时向支付邮箱发送含订单号、永久访问链接与 14 天未使用退款说明的收据邮件。
- **禁止副作用**：严禁创建任何周期性自动续费；同一 Webhook 重放不得重复发积分。
- **验证方法**：沙盒支付并重放同一 Webhook 2 次，断言积分只加 1 次、水印消失、订单收据邮件发出且可在 `/projects` 凭邮箱验证码找回。
- **示例**：支付成功顶部横幅 = `"Complete Yard Plan unlocked (40 credits · one-time payment, never renews). Receipt & project link sent to your email."`
- **优先级**：P0

### AC-006 · 4 风格一键并排对比板 (P1)
- **起始条件**：用户持有 Complete ($19.99) 权限，处于已生成的 `/result/<id>`。
- **触发**：用户点击「Compare 4 Styles」并选择 4 种风格。
- **预期产出**：`WHEN` 触发对比，`THE SYSTEM SHALL` 扣除 4 积分并排生成同一原图的 4 种高清无水印风格图，支持点击放大与单张下载。
- **禁止副作用**：积分不足 4 点或 Start 档用户点击时不得扣费，须展示明确升级/加购提示。
- **验证方法**：Complete 账号触发 4 风格对比断言扣 4 积分并展示 4 张图；Start 账号点击断言不扣费且提示升级。
- **示例**：Start 档提示 = `"4-Style Comparison & USDA Plant Guide are included in the Complete Yard Plan ($19.99 one-time)."`
- **优先级**：P1

### AC-007 · 代码级 USDA 植物参考清单 PDF 导出（无价格估算） (P0)
- **起始条件**：用户持有 Complete ($19.99) 权限，处于已生成的 `/result/<id>`。
- **触发**：用户点击「Download USDA Plant Guide PDF」。
- **预期产出**：`WHEN` 请求导出，`THE SYSTEM SHALL` 在 15 秒内由**代码查询真实 USDA 气候带植物数据集**筛出 4–6 种适配该邮编气候带与光照/低维护偏好的本地植物（含英文俗名、拉丁学名、成熟尺寸、光照/浇水需求），交由文本模型排版为 1 页可打印 PDF（附 Before/After 对比图与醒目免责声明）。
- **禁止副作用**：**严禁输出任何施工造价估算、植物采购数量承诺或未经 USDA 库校验的虚构植物**。
- **验证方法**：分别对明尼苏达（Zone 4b）与奥斯汀（Zone 8b）导出 PDF，断言 Zone 4b 清单绝不出现热带植物、PDF 不含任何美元报价估算、且顶部包含非施工图声明。
- **示例**：PDF 顶部声明与植物行 = `"Visual inspiration & USDA Zone 8b plant reference only — not a construction blueprint or contractor quote." | "Texas Sage (Leucophyllum frutescens) · Full Sun · Mature 4–5 ft · Low Water"`
- **优先级**：P0

### AC-008 · 空间与气候带程序化 SEO 页与 GEO 资产 (P1)
- **起始条件**：爬虫或访客请求 `/`、4 个空间页、任一 `/{space}-zone-{x}` 程序化页及 `/llms.txt`。
- **触发**：HTTP GET 请求。
- **预期产出**：`WHEN` 请求上述页面，`THE SYSTEM SHALL` 返回服务端渲染的独立 `<title>`、`<meta description>`、Canonical URL、该气候带真实植物列表与 FAQPage JSON-LD；`/llms.txt` 返回 200 纯文本说明。
- **禁止副作用**：不同空间/气候带子页不得共用重复 Title/H1。
- **验证方法**：请求 `/ai-backyard-design` 与 `/backyard-design-zone-8b` 检查独立 meta、JSON-LD 与 `/llms.txt` 200 响应。
- **示例**：`/backyard-design-zone-8b` H1 = `"AI Backyard Design for USDA Zone 8b — Heat-Tolerant & Low-Maintenance Ideas"`
- **优先级**：P1

### AC-009 · 隐私自动清理、一键删除与展示 Opt-In (P0)
- **起始条件**：用户处于 `/studio`、`/projects` 或访问 `/privacy`、`/terms`、`/refund`。
- **触发**：用户上传照片时未勾选展示授权；或在 `/projects` 点击「Delete All My Photos & Data」并确认；或照片达到保留期限（免费 7 天 / 付费 180 天）。
- **预期产出**：`WHILE` 用户未显式勾选 opt-in，`THE SYSTEM SHALL` 禁止将其原图或效果图用于公开画廊；`WHEN` 用户确认删除或到达保留期限，`THE SYSTEM SHALL` 永久删除原图、效果图与关联记录，原图片 URL 返回 404。
- **禁止副作用**：删除后不得保留可公开访问的图片缓存链接。
- **验证方法**：执行一键删除后重访原结果页与图片直链，断言均返回 404；检查默认上传表单断言展示授权复选框默认为未勾选。
- **示例**：删除成功提示 = `"All your uploaded photos, generated designs, and project records have been permanently deleted."`
- **优先级**：P0

---

## 11. 技术可行性初判（只判可行性，不做选型与架构）

| 功能 | 大概靠什么实现 | 有没有现成轮子（已核实真实链接） | 难度量级 |
|---|---|---|---|
| **照片上传与前端压缩** | 浏览器端压缩缩放 + 对象存储直传 | 有（标准 Web File API + 主流对象存储 SDK） | 低（小白能做） |
| **美国邮编 → USDA 气候带 + 真实植物库筛选** | 静态邮编映射表 + 结构化 USDA 气候带植物 JSON 表代码过滤 | 有：[waldoj/frostline](https://github.com/waldoj/frostline)（驱动 `phzmapi.org` 的开源 USDA 邮编-气候带静态数据） | 低（小白能做） |
| **自动房屋/围栏保结构庭院重绘** | 现成海外合规节点保结构图生图 API（BytePlus ModelArk Seedream 4.5/5.5、FLUX.1 Kontext、Gemini Image 企业通道，具体选型由 30 张真图盲测决定） | 有（主流商业视觉编辑 API，均支持按张计费且失败不扣费） | 中（需要经验，写码前先花 $5 跑 30 张真图盲测） |
| **水印与 768px 免费预览处理** | 服务端图像处理库缩放 + 居中斜纹水印合成 | 有（标准开源图像处理库如 Sharp） | 低（小白能做） |
| **USDA 植物参考 PDF 生成** | 代码筛出真实植物 JSON + 轻量文本模型排版说明 + HTML 转 PDF | 有（标准多模态/文本 API + 现成 PDF 渲染库） | 低（小白能做） |
| **防刷（邮箱验证码 + 临时邮箱黑名单 + IP/指纹限频）** | 现成发信服务 + 开源临时邮箱域名黑名单 + 边缘限频 | 有（成熟开源一次性邮箱域名列表 + 主流人机验证/限频组件） | 低（小白能做） |
| **MoR 一次性收款 + 订单找回** | 海外 MoR（Paddle / Creem / Lemon Squeezy）托管结账 + Webhook 幂等入账 | 有（官方托管结账与 SDK，具体选型留给 tech-spec） | 低（小白能做） |

> 结论：砍掉手涂遮罩与冬季视图后，全站工程复杂度大幅下降，全部核心功能均有成熟低成本轮子；**最关键的前置风险已通过 30 张真实住宅照片盲测解除**（`Doubao-Seedream-5.5` 实测保结构通过率 **86.7%**、有效院子图 **89.7%**、单张成本 ≈ **$0.018**，远超 ≥ 60% 与 ≤ $0.15 红线；正式上线时切海外合规节点 BytePlus ModelArk 或付费版 Gemini）。

---

## 12. Out of Scope（本版明确不做）

1. **不做任何周期性订阅（月付/年付）**：反订阅是核心差异化卖点。
2. **不做手涂遮罩交互（Manual Masking）与局部文字重绘（Inpaint）**：重交互拖慢首版，先靠自动保结构模型跑通。
3. **不做冬季四季视图（Winter View）**：对美国南部 Zone 9–11 无雪带无意义且易失真。
4. **不做施工造价估算、植物采购数量承诺与 CAD/DWG 导出**：单张照片推不出面积尺寸，易引退款与法律责任。
5. **不做 Pro $39.99 档与“商业版权授权”承诺**：纯 AI 图无可版权性，且普通房主不需要 100 张图。
6. **不做多语言界面（西/法/德）、原生 App、Pinterest 运营与室内/厨房改造**：首版单点打穿美国英语庭院，跑出稳定首单后再扩。

阻塞型未决项：无（品牌名、域名可用性、首发语言、主要设备、防刷、两档一次性定价、隐私保留期与合规条款均已落定；仅剩上线前由用户自行购买 `trueyardai.com` 域名）。

---

## 13. 自我审稿与交叉审核结论

| 视角 | 发现的问题 | 已改成什么 |
|---|---|---|
| **glm-5.4 交叉审核 · 瘦身与定价** | 初版含手涂遮罩、冬季视图、施工估价 PDF、Pro 商业权太胖且带退款/版权雷 | 全部砍入 Out of Scope；定价收束为极简两档（Start $9.99 / Complete $19.99），PDF 改为代码级 USDA 植物参考（不含价格） |
| **glm-5.4 交叉审核 · 防刷与水印** | 仅邮箱验证码防不住临时邮箱，免费重跑等于白嫖两次推理，未定水印强度 | 补齐临时邮箱黑名单 + IP/指纹限频；取消免费重跑（挪至付费后）；写死免费图 ≤ 768px + 居中斜纹水印 |
| **glm-5.4 交叉审核 · 隐私与 SEO** | 房屋照+邮编属可识别住址需明示保留期与删除权；新域名 5 页 3 个月抢不到 2027 春季自然量 | 写死免费 7 天 / 付费 180 天自动删 + 一键删 + 海外不训练 API + 展示 opt-in；改为 2027 春季广告测转化 + 铺气候带程序化 SEO 页备战 2028 春季 |
| **零上下文 & 状态覆盖** | 需确保订单找回、Webhook 幂等、超时退额度均落进页面与 AC | 已补 `/projects` 订单找回、邮件收据直链、`AC-003`–`AC-005` 并发与失败全覆盖 |
| **自相矛盾扫描** | 核对跨切面、首页清单、AC、Out of Scope 与 `confirm.md` | 全部口径已完全统一为两档定价、零估算价格、英语单语与自动保结构 |
