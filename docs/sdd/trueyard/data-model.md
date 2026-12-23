# TrueYard 数据模型设计 (`data-model.md`)

> source: docs/sdd/trueyard/spec.md · 数据库：Neon Postgres（`@neondatabase/serverless`，与 `take_test` 保持同一套栈，强事务防额度超扣与 Webhook 重复入账）

## 1. 实体与字段清单

### `users`（房主轻量身份，免密邮箱登录）
| 字段 | 类型 | 约束 | 服务 AC | 说明 |
|---|---|---|---|---|
| `id` | `uuid` | PK | AC-003, AC-005 | 内部用户 ID |
| `email` | `text` | UNIQUE, NOT NULL | AC-003, AC-005 | 小写归一化邮箱 |
| `free_preview_used` | `boolean` | DEFAULT false | AC-003 | 是否已消耗 1 次免费预览 |
| `deleted_at` | `timestamptz` | NULL | AC-009 | 一键删号时间（软标+立即清 R2 照片，保留匿名订单税务记录） |
| `created_at` | `timestamptz` | DEFAULT now() | - | 创建时间 |

### `email_otps`（6 位免密验证码）
| 字段 | 类型 | 约束 | 服务 AC | 说明 |
|---|---|---|---|---|
| `id` | `uuid` | PK | AC-003 | 记录 ID |
| `email` | `text` | INDEX, NOT NULL | AC-003 | 目标邮箱 |
| `code_hash` | `text` | NOT NULL | AC-003 | SHA-256 哈希后的 6 位码，不明文存 |
| `expires_at` | `timestamptz` | NOT NULL | AC-003 | 10 分钟过期 |
| `attempts` | `int` | DEFAULT 0 | AC-003 | 错 5 次锁定 |
| `consumed_at` | `timestamptz` | NULL | AC-003 | 核销时间 |

### `orders`（一次性项目包订单，绝无订阅字段）
| 字段 | 类型 | 约束 | 服务 AC | 说明 |
|---|---|---|---|---|
| `id` | `uuid` | PK | AC-005 | 订单 ID |
| `user_id` | `uuid` | FK → `users.id` | AC-005 | 所属用户（删号后仍保留匿名订单号与税额记录满足税法） |
| `mor_provider` | `text` | NOT NULL | AC-005 | `waffo`（Waffo Pancake，`https://pancake.waffo.ai/`） |
| `mor_order_id` | `text` | UNIQUE, NOT NULL | AC-005 | MoR 外部订单号，作为 Webhook 幂等唯一键 |
| `plan_code` | `text` | NOT NULL | AC-005 | `start_999` (15 HD) / `complete_1999` (40 HD + 4-style + PDF) |
| `amount_cents` | `int` | NOT NULL | AC-005 | `999` 或 `1999`（USD） |
| `designs_total` | `int` | NOT NULL | AC-005 | `15` 或 `40` |
| `designs_remaining` | `int` | NOT NULL, CHECK >= 0 | AC-005, AC-006 | 剩余可用高清次数（原子递减） |
| `status` | `text` | NOT NULL | AC-005 | `paid` / `refunded` / `forfeited_on_delete` |
| `expires_at` | `timestamptz` | NOT NULL | AC-005, AC-009 | 购买后 180 天（对应 R2 `paid/` 自动删除周期） |
| `created_at` | `timestamptz` | DEFAULT now() | AC-005 | 下单时间 |

### `renders`（生图任务与结果记录）
| 字段 | 类型 | 约束 | 服务 AC | 说明 |
|---|---|---|---|---|
| `id` | `uuid` | PK | AC-004 | 结果页 `/result/<id>` 公开 ID |
| `user_id` | `uuid` | FK → `users.id` | AC-004 | 所属用户 |
| `order_id` | `uuid` | FK → `orders.id`, NULL | AC-005 | 免费预览为 NULL，付费图关联订单 |
| `idempotency_key` | `text` | UNIQUE, NOT NULL | AC-003, AC-004 | 前端生成防双击重复生图 |
| `is_free_preview` | `boolean` | NOT NULL | AC-003 | 是否为免费 768px 水印预览 |
| `zip_code` | `text` | NOT NULL | AC-002 | 5 位美国邮编（或手动 Zone） |
| `usda_zone` | `text` | NOT NULL | AC-002, AC-007 | 如 `8b`，与结果页植物清单同源 |
| `space_type` | `text` | NOT NULL | AC-002 | `backyard` / `front_yard` / `patio` / `garden` |
| `style_slug` | `text` | NOT NULL | AC-002 | 12 种风格之一 |
| `low_maintenance` | `boolean` | DEFAULT true | AC-002 | 低维护硬景开关 |
| `diy_budget` | `boolean` | DEFAULT true | AC-002 | 预算友好开关 |
| `showcase_opt_in` | `boolean` | DEFAULT false | AC-009 | 公开展示授权（默认 false） |
| `source_r2_key` | `text` | NOT NULL | AC-001, AC-009 | `free/<uid>/<id>_src.jpg` 或 `paid/<uid>/<id>_src.jpg` |
| `preview_r2_key` | `text` | NULL | AC-003 | 768px 水印预览图 Key |
| `hd_r2_key` | `text` | NULL | AC-005 | 2K 高清无水印原图 Key（仅付费后可签发下载链接） |
| `pdf_r2_key` | `text` | NULL | AC-007 | 缓存的 USDA 植物清单 PDF Key |
| `free_rerender_used` | `boolean` | DEFAULT false | AC-004 | 每张原图限 1 次偏移免费重跑 |
| `status` | `text` | NOT NULL | AC-003, AC-004 | `queued` / `processing` / `succeeded` / `failed` |
| `error_code` | `text` | NULL | AC-004 | 脱敏错误码（绝不存/透传第三方原始堆栈） |
| `cost_micros` | `int` | DEFAULT 0 | - | 真实 API 成本（微美元），供日熔断与 `/admin` 统计 |
| `deleted_at` | `timestamptz` | NULL | AC-009 | 用户一键删或到期清理标记 |
| `created_at` | `timestamptz` | DEFAULT now() | - | 创建时间 |

### `abuse_guards` & `daily_cost_ledger`（防刷与日费用熔断）
| 表 | 核心字段 | 服务 AC | 说明 |
|---|---|---|---|
| `abuse_guards` | `key_hash` (PK: IP/指纹哈希), `free_count`, `window_start` | AC-003 | 同 IP/设备指纹 24h 免费限流 |
| `daily_cost_ledger` | `utc_date` (PK), `free_cost_micros`, `paid_cost_micros`, `free_alert_sent_at`, `paid_alert_sent_at` | 全局底线 | **分层熔断**：免费层日成本 ≥ `$10` 立即暂停免费预览并发告警；付费层永不阻断，达阈值仅发告警 |

## 2. 关键事务与一致性约束
1. **付费扣减原子化**：`UPDATE orders SET designs_remaining = designs_remaining - $n WHERE id = $orderId AND designs_remaining >= $n AND status = 'paid' AND expires_at > now() RETURNING designs_remaining`，杜绝并发超扣。
2. **失败/超时自动退回**：任务置为 `failed` 时，在同一事务中将扣减的 `designs_remaining` 加回，并记录 `cost_micros = 0`（免费预览则重置 `free_preview_used = false`）。
3. **14 天 0 消耗秒退**：校验 `designs_remaining = designs_total AND status = 'paid' AND now() - created_at <= interval '14 days'`，先原子将 `status` 设为 `refund_pending` 并冻结 `designs_remaining = 0`，再调 MoR Refund API，成功置为 `refunded`。
