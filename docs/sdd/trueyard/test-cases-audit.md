# TrueYard 测试用例全量审计与补齐清单 (`test-cases-audit.md`)

> 审计基准：`docs/sdd/trueyard/spec.md`（AC-001 ~ AC-009）、`contracts/api.md`、`data-model.md`、`test-cases` 十类目录  
> 现有基线：33 条单元测试 + 2 条端到端冒烟（共 35 条，0 fail / 0 skipped）

---

## 一、十类目录覆盖现状与遗漏矩阵

| 类别 | 适用性 | 现有覆盖 | 发现的明确遗漏（待补齐） |
|---|---|---|---|
| 1. 输入 | 适用 | 25MB/MIME/非法邮编/一次性邮箱/非 `DELETE` | 缺少畸形输入样本（空值、超长串、零宽字符、XSS/SQL 注入串、emoji、前后空格）对 `normalizeEmail`/`lookupUsdaZoneByZip`/`filterPlantsForZone`/`isValidUuid` 的参数化压测 |
| 2. 状态 | 适用 | 未登录、免费用完、额度不足 4、重跑已用完 | 缺少 `GET /api/renders/[id]` 过期（`expires_at < now()`）与软删除（`deleted_at IS NOT NULL`）返回 404；缺少订单已退款后 `GET /api/renders/[id]` 回退未解锁态与 `rerender` 拒绝 |
| 3. 网络与上游 | 适用 | 主→备降级、静默重试 1 次、上游超时退额、Waffo 退款 502 回滚 | 缺少 `/api/health` 数据库可达（200）与不可达（503）双分支单测；缺少 WebP 源图生成 PDF 兜底转 JPEG 测试 |
| 4. 支付 | 适用 | RSA 签名/验签、Webhook 重放幂等、14 天 0 消耗退款 | 缺少 Webhook 币种非 USD / 金额低于套餐价拒单（400）；缺少 `refund.succeeded` 乱序先到返回 500 触发重试；缺少已绑定解锁图的订单拒绝零消耗秒退（防零成本套利） |
| 5. AI 产品特有 | 适用 | 保结构 Prompt 锁定、USDA 代码硬过滤绝不跨带、零美元造价、非施工图声明 | 已有较强覆盖，需确认全量 10 个 SEO 页与 PDF 均无 `$` 造价 |
| 6. 登录与用户身份 | 适用 | Gmail 别名归一化、OTP 核销/5 次锁定、跨用户 `GET /api/renders/[id]` 403 | 缺少 `GET /api/projects` 未登录 401 与已登录仅返回本人订单（含 14 天 `refundable` 精确判定）；缺少 `GET /api/pdf/[renderId]` 横向越权与 `start_999` 纵向越权（仅 `complete_1999` 可下 PDF） |
| 7. 接口稳定性 | 适用 | `idempotencyKey` 幂等、IP 限频 429、Cron 鉴权与僵死巡检 | 缺少 `GET /api/health` 响应契约校验；缺少 `POST /api/upload-url` 非法 JSON / 负数 `fileSize` 边界 |
| 8. UI 与交互 | 适用 | 此前在本地做了部分页面静态核验 | 需针对真实公网生产环境 `https://trueyard.vercel.app` 从首页 `/` 开始全站逐页逐功能 + 1440px / 390px 双视口实测（含真实上传图到线上 Vercel Blob、邮编切换、一次性邮箱拦截、SEO 预填跳转、404 页） |
| 9. 多语言 | **不适用** | — | 本期为美区单语言英文产品（`lang="en"`），无多语言切换器或 RTL 路由；但需确保正文零模板变量/占位符泄漏（已由 `infra_audit.py` 17 页全绿覆盖） |
| 10. 安全（矛与盾） | 适用 | 伪造 `sourceKey` 拦截、`uploadToken` 防篡改、QStash 生产 Fail-Closed、CCPA `DELETE` | 缺少新增 **Vercel Blob 私有代理短时签名**（`signStorageAction` / `verifyStorageAction`）的篡改、过期、跨动作（`get` 冒充 `put`）拒绝测试 |

---

## 二、待补齐的可执行自动化用例清单

| 编号 | 模块 | 用例 | 具体输入与操作 | 预期结果 | 类别 | 视口 |
|---|---|---|---|---|---|---|
| TC-01 | 私有存储签名 | `signStorageAction` / `verifyStorageAction` 安全边界 | 签发 `put` 与 `get` 短时签名；分别验证合法通过、篡改 key 拒绝、篡改 sig 拒绝、过期时间戳拒绝、`get` 签名冒充 `put` 拒绝 | 仅完全匹配且未过期的签名返回 `true`，其余一律 `false` | 安全 | 无关 |
| TC-02 | 健康检查 | `handleHealthCheck` 真实依赖探测双分支 | 分别注入正常 `pingDb` 与抛错 `pingDb` | 正常返回 `200 { ok: true, db: "ok" }` 且 `latencyMs >= 0`；失败返回 `503 { ok: false, db: "unreachable" }` | 网络与上游 | 无关 |
| TC-03 | 项目查询 | `GET /api/projects` 鉴权与 `refundable` 判定 | 未登录调用返回 401；已登录返回 3 笔订单（0 消耗 3 天内、已消耗 1 次、0 消耗 15 天前） | 未登录 401；已登录 200 且仅第一笔 `refundable: true`，其余为 `false` | 登录与用户身份 | 无关 |
| TC-04 | PDF 权限与 WebP | `GET /api/pdf/[renderId]` 越权拦截 + WebP 兜底转 JPEG | 跨用户访问、Starter 档访问；传入真实 `sharp` 生成的 WebP Buffer 给 `renderPlantGuidePdfBuffer` | WebP 图片正常转码输出 `%PDF-` 合法 1 页 PDF 且无 `$` 造价 | 安全 / 网络与上游 | 无关 |
| TC-05 | 支付套利防护 | 退款后 `GET /api/renders/[id]` 吊销解锁态 + `rerender` 拒绝 | 构造 `order_status: "refunded"` 的 render 记录分别调 `handleGetRender` 与 `handleRerender` | `handleGetRender` 返回 `isUnlocked: false` 且 `hdDownloadUrl: null`；`handleRerender` 返回 403 | 支付 / 状态 | 无关 |
| TC-06 | 支付风控 | Webhook 非 USD 币种 / 低价金额拒单 + 乱序退款返回 500 + 绑定图订单禁零消耗秒退 | 分别发 `currency: "EUR"`、`amountCents: 100`、`refund.succeeded` 未找到订单；对 `has_bound_renders: true` 调退款 | 非法币种/金额返 400；乱序退款返 500；已绑定图订单拒绝退款返 409 | 支付 / 安全 | 无关 |
| TC-07 | 结果过期态 | `GET /api/renders/[id]` 过期与软删返回 404 | 分别构造 `expires_at` 为过去时间与 `deleted_at` 非空的 render | 均返回 404，绝不签发 R2/Blob URL | 状态 | 无关 |
| TC-08 | 畸形输入压测 | 问题输入样本打入邮箱归一化、邮编查带、植物过滤、UUID 校验 | 注入空串、超长 5000 字符、零宽字符、XSS `<script>`、SQL 注入、emoji、前后空格、边界数字等 20+ 畸形样本 | 全程零未捕获异常、返回类型严格合法、分支计数 `>= 10` | 输入 | 无关 |
| TC-09 | 全站真浏览器实测 | 公网 `https://trueyard.vercel.app` 从首页起逐页功能与双视口回归 | 桌面 1440×900 与移动 390×844 逐页交互测试（首页→工作台真上传→定价→项目隐私→结果页空态→SEO 预填→法律页→404） | 0 控制台报错、0 横向溢出、全功能交互符合预期 | UI 与交互 | 1440×900 & 390×844 |
