import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { getUtcDateKey, isValidUuid } from "../lib/db.ts";
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  MAX_UPLOAD_BYTES,
  createWatermarkedPreview,
  stripExifMetadata,
} from "../lib/r2.ts";

test("001_init.sql 包含全部 6 张核心表、关键约束且括号与语句结构完整", () => {
  const sqlPath = resolve(process.cwd(), "db/migrations/001_init.sql");
  const sql = readFileSync(sqlPath, "utf8");

  const requiredTables = [
    "users",
    "email_otps",
    "orders",
    "renders",
    "abuse_guards",
    "daily_cost_ledger",
  ];
  for (const table of requiredTables) {
    assert.match(
      sql,
      new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\s*\\(`),
      `缺少建表语句: ${table}`
    );
  }

  // 校验括号配对完整
  let depth = 0;
  for (const ch of sql) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    assert.ok(depth >= 0, "SQL 存在多余右括号");
  }
  assert.equal(depth, 0, "SQL 存在未闭合左括号");

  // 校验关键业务约束
  assert.match(sql, /mor_order_id TEXT NOT NULL UNIQUE/);
  assert.match(sql, /idempotency_key TEXT NOT NULL UNIQUE/);
  assert.match(sql, /designs_remaining >= 0 AND designs_remaining <= designs_total/);
  assert.match(sql, /plan_code IN \('start_999', 'complete_1999'\)/);
  assert.match(sql, /status IN \('paid', 'refund_pending', 'refunded', 'forfeited_on_delete'\)/);
  assert.match(sql, /space_type IN \('backyard', 'front_yard', 'patio', 'garden'\)/);
  assert.match(sql, /status IN \('queued', 'processing', 'succeeded', 'failed'\)/);
});

test("stripExifMetadata 能真实剥离 EXIF 并限制长边不超过 2048px", async () => {
  const input = await sharp({
    create: {
      width: 2400,
      height: 1600,
      channels: 3,
      background: { r: 120, g: 150, b: 110 },
    },
  })
    .withExif({
      IFD0: {
        Make: "Apple",
        Model: "iPhone 15 Pro",
      },
    })
    .jpeg({ quality: 85 })
    .toBuffer();

  const beforeMeta = await sharp(input).metadata();
  assert.ok(beforeMeta.exif, "测试输入应包含 EXIF 元数据");

  const stripped = await stripExifMetadata(input);
  const afterMeta = await sharp(stripped).metadata();

  assert.equal(afterMeta.exif, undefined, "输出图片不应再包含 EXIF 元数据");
  assert.equal(afterMeta.format, "jpeg");
  assert.ok((afterMeta.width ?? 0) <= 2048, "宽度应被限制在 2048px 以内");
  assert.ok((afterMeta.height ?? 0) <= 2048, "高度应被限制在 2048px 以内");
});

test("createWatermarkedPreview 能真实输出 768px 宽 JPEG 预览图", async () => {
  const input = await sharp({
    create: {
      width: 1600,
      height: 1200,
      channels: 3,
      background: { r: 180, g: 170, b: 150 },
    },
  })
    .jpeg({ quality: 85 })
    .toBuffer();

  const preview = await createWatermarkedPreview(input);
  const meta = await sharp(preview).metadata();

  assert.equal(meta.format, "jpeg");
  assert.equal(meta.width, 768);
  assert.equal(meta.height, 576);
});

test("db 与 r2 基础工具常量与校验函数行为正确", () => {
  assert.equal(isValidUuid("550e8400-e29b-41d4-a716-446655440000"), true);
  assert.equal(isValidUuid("not-a-uuid"), false);
  assert.equal(getUtcDateKey(new Date("2026-12-23T18:30:00Z")), "2026-12-23");
  assert.equal(MAX_UPLOAD_BYTES, 20 * 1024 * 1024);
  assert.equal(ALLOWED_UPLOAD_MIME_TYPES.has("image/jpeg"), true);
  assert.equal(ALLOWED_UPLOAD_MIME_TYPES.has("image/png"), true);
  assert.equal(ALLOWED_UPLOAD_MIME_TYPES.has("image/webp"), true);
  assert.equal(ALLOWED_UPLOAD_MIME_TYPES.has("image/gif"), false);
});
