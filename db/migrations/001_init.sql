-- TrueYard Neon Postgres 初始化迁移（001_init.sql）
-- 对齐 docs/sdd/trueyard/data-model.md，强事务防额度超扣与 Webhook 重复入账

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. 房主轻量身份（免密邮箱登录）
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  free_preview_used BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. 6 位免密验证码（不明文存储验证码）
CREATE TABLE IF NOT EXISTS email_otps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  consumed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_email_otps_email_created
  ON email_otps (email, created_at DESC);

-- 3. 一次性项目包订单（绝无订阅字段）
CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  mor_provider TEXT NOT NULL DEFAULT 'waffo',
  mor_order_id TEXT NOT NULL UNIQUE,
  merchant_external_id TEXT NULL,
  plan_code TEXT NOT NULL CHECK (plan_code IN ('start_999', 'complete_1999')),
  amount_cents INT NOT NULL CHECK (amount_cents > 0),
  designs_total INT NOT NULL CHECK (designs_total > 0),
  designs_remaining INT NOT NULL CHECK (designs_remaining >= 0 AND designs_remaining <= designs_total),
  status TEXT NOT NULL CHECK (status IN ('paid', 'refund_pending', 'refunded', 'forfeited_on_delete')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_user_status
  ON orders (user_id, status, expires_at DESC);

-- 4. 生图任务与结果记录
CREATE TABLE IF NOT EXISTS renders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  order_id UUID NULL REFERENCES orders(id),
  parent_render_id UUID NULL REFERENCES renders(id),
  credit_charged BOOLEAN NOT NULL DEFAULT TRUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  is_free_preview BOOLEAN NOT NULL,
  zip_code TEXT NOT NULL,
  usda_zone TEXT NOT NULL,
  space_type TEXT NOT NULL CHECK (space_type IN ('backyard', 'front_yard', 'patio', 'garden')),
  style_slug TEXT NOT NULL,
  low_maintenance BOOLEAN NOT NULL DEFAULT TRUE,
  diy_budget BOOLEAN NOT NULL DEFAULT TRUE,
  showcase_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
  source_r2_key TEXT NOT NULL,
  preview_r2_key TEXT NULL,
  hd_r2_key TEXT NULL,
  pdf_r2_key TEXT NULL,
  free_rerender_used BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'succeeded', 'failed')),
  error_code TEXT NULL,
  cost_micros INT NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),
  expires_at TIMESTAMPTZ NULL,
  deleted_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_renders_user_created
  ON renders (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_renders_status_updated
  ON renders (status, updated_at ASC)
  WHERE status IN ('queued', 'processing');

CREATE INDEX IF NOT EXISTS idx_renders_free_cleanup
  ON renders (expires_at ASC)
  WHERE order_id IS NULL AND deleted_at IS NULL AND expires_at IS NOT NULL;

-- 5. 防刷限流（同 IP / 设备指纹 24h 免费限流）
CREATE TABLE IF NOT EXISTS abuse_guards (
  key_hash TEXT PRIMARY KEY,
  free_count INT NOT NULL DEFAULT 0 CHECK (free_count >= 0),
  window_start TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. 分层日费用熔断账本（免费层达 $10/天 停免费；付费层永不阻断仅告警）
CREATE TABLE IF NOT EXISTS daily_cost_ledger (
  utc_date DATE PRIMARY KEY,
  free_cost_micros BIGINT NOT NULL DEFAULT 0 CHECK (free_cost_micros >= 0),
  paid_cost_micros BIGINT NOT NULL DEFAULT 0 CHECK (paid_cost_micros >= 0),
  free_alert_sent_at TIMESTAMPTZ NULL,
  paid_alert_sent_at TIMESTAMPTZ NULL
);
