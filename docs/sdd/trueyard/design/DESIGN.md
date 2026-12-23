# DESIGN.md · TrueYard

> 来源：`pages/index.html`、`pages/studio.html`、`pages/result--paywall.html`、`pages/result.html`、`pages/pricing.html`、`pages/projects.html`、`pages/seo-zone.html`、`pages/legal.html`。所有数值以 `tokens.css` 为准，这里只写使用规范与边界。

## 一句话
一份给美国独栋房主看的「本地园艺师实景改造提案册」：大留白、真实 Before/After 实景、温暖陶土砖红与石灰纸白，看完觉得靠谱、可落地、绝无订阅套路。

## 颜色
| 变量 | 用在哪 | 不许用在哪 |
| --- | --- | --- |
| `--bg-canvas` (`#F7F4EE`) | 全站页面底色（`index.html`、`studio.html` 等） | 卡片内部底色（卡片用 `--bg-surface` 拉开层级） |
| `--bg-surface` (`#FFFFFF`) | 上传卡、表单块、定价卡、结果对比框与吸底栏 | 整页大背景 |
| `--ink-primary` (`#1C211D`) | 标题、正文、次按钮边框与选中态空间胶囊 | 弱提示或免责小字 |
| `--ink-secondary` (`#535C54`) | 副标题、植物学名、说明与免责声明（对比度 ≥ 4.5:1） | 主 CTA 文字 |
| `--accent-primary` (`#B54B2A`) | 唯一主 CTA 按钮、Logo 圆点、推荐套餐边框、选中态高亮 | 超过 10% 页面面积的大色块填充 |
| `--sage-primary` / `--sage-soft` | USDA Zone 气候带徽章、已勾选/已完成对勾、1st preview free 标签 | 主 CTA 按钮 |
| `--status-danger` / `--status-danger-bg` | 渲染失败图标（`result--error.html`）、永久删除确认区（`projects.html`） | 普通提示或促销角标 |

## 字体
- 标题：`Fraunces`（Google Fonts，SIL OFL 1.1），字重 `500/600`，行高 `1.03–1.15`，首屏大标题电脑端 `--text-hero-desktop`（60px）/ 手机端 `--text-hero-mobile`（36px）。
- 正文：`Plus Jakarta Sans`（Google Fonts，SIL OFL 1.1），字重 `400/500/600/700`，正文 `--text-base`（16px），行高 `1.5–1.65`。
- 仅在价格数字、按钮文案与块标题使用 `600/700` 加粗。

## 间距和圆角
- 间距统一使用 `--space-1`（4px）至 `--space-16`（64px）；主容器最宽 `--container-max`（1240px），阅读型法律页 780px（`legal.html`）。
- 圆角统一使用 `--radius-sm`（8px，输入框/小按钮）、`--radius-md`（12px，主按钮/图片框）、`--radius-lg`（18px，卡片）、`--radius-xl`（22px，首屏实景舞台）、`--radius-pill`（999px，徽章与胶囊）。

## 组件
- **主按钮（`.primary-btn`）**：陶土砖红底白字，最小高度 48–54px，每屏只允许出现 1 个视觉主角主按钮；hover 切 `--accent-hover`；处理中锁定防重复提交（见 `index.html`、`result--paywall.html`）。
- **次按钮（`.secondary-btn`）**：白底或浅石底配 `--ink-primary` / `--border-strong` 描边，用于备选套餐或辅助动作（见 `pricing.html`、`result.html`）。
- **Before/After 滑块（`.compare-box`）**：全站标志性组件；必须具备触屏三件套——首次加载自动扫一遍、点按即切换 Before/After、把手热区 ≥ 44px（见 `index.html`）。
- **输入框与 6 格 OTP（`.zip-input`、`.otp-box`）**：高度 46px，聚焦使用 2px `--accent-primary` 外框；6 格验证码支持自动跳焦与整串粘贴（见 `studio.html`）。
- **吸底转化条（`.mobile-sticky-cta` / `.mobile-sticky-buy`）**：仅在 ≤ 900px 手机端常驻底部，固定展示单动作 CTA 与一行信任承诺（见 `studio.html`、`result--paywall.html`）。

## 图片和图标
- 图标库：全站统一使用 **Phosphor Icons**（细线 Regular，MIT 免费商用），严禁混用表情符号或 AI 手画 SVG 图标。
- 图片：全部使用真实北美住宅前后院实拍与实测无修图输出（来源与授权登记于 `assets/README.md`），统一 `object-fit: cover` 配合 `4/3` 比例，正式上线首屏需转响应式 AVIF + preload 保证移动 4G LCP ≤ 2s。

## 标志性元素
- **带「Before · Real Photo / After · House & Fence Intact」标签的自动演示实景对比滑块** + **5 位美国邮编即时解析 USDA Zone 徽章**；每页最多 1 个主滑块（见 `index.html`、`result--paywall.html`、`result.html`、`seo-zone.html`）。

## 手机和电脑
- **手机端（390px 主力，占 66% 流量）**：首页首屏严格一屏闭环（短标题 → 36vh 实景滑块 → 单动作上传卡，主按钮底部 ≤ 660px）；`studio` 与 `result--paywall` 采用底部常驻吸底 CTA 栏；所有多列网格退化为单列，严禁横向溢出（Grid 子项强制 `min-width: 0`）。
- **电脑端（1440px）**：首页采用全宽实景大片舞台 + 右下悬浮单动作上传卡；`studio` 与 `result--paywall` 采用左预览/右操作双栏 Sticky 布局，减少垂直滚动。

## 不能做
1. **绝不用紫蓝 AI 发光渐变、机器人或小星星图标**，拒绝廉价“AI 工具味”。
2. **绝不把页面做成暗黑模式底色**，阳光庭院实景在深底上显得压抑。
3. **绝不编造任何 `spec.md` 里没有的用户好评、星级或用户数量**。
4. **绝不在对外 UI 里写 `credits` 或工程黑话（如 `Auto Structure Lock`）**，统一用 `HD designs` 与 `House & fence kept intact`。
5. **绝不在首屏塞多个表单输入或按钮**，首屏只留「上传 1 张照片」单一动作。
6. **绝不用高强度模糊或中心厚水印糊死结果图**，水印只放轻角标，植物表锁态用平滑渐隐 + 锁图标。
7. **绝不在页面 HTML 里写死色值**，全部引用 `tokens.css` 变量。
