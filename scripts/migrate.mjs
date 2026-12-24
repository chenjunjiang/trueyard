#!/usr/bin/env node
// 一键在 Neon Postgres 执行 db/migrations/001_init.sql 建表迁移
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "@neondatabase/serverless";

const url = process.env.DATABASE_URL?.trim();
if (!url) {
  console.error("❌ 缺少 DATABASE_URL 环境变量，无法执行数据库迁移。");
  process.exit(1);
}

const sqlPath = resolve(process.cwd(), "db/migrations/001_init.sql");
const migrationSql = readFileSync(sqlPath, "utf8");

const pool = new Pool({ connectionString: url });
const client = await pool.connect();
try {
  await client.query("BEGIN");
  await client.query(migrationSql);
  await client.query("COMMIT");
  console.log("✅ Neon Postgres 迁移 001_init.sql 执行成功。");
} catch (err) {
  await client.query("ROLLBACK").catch(() => {});
  console.error("❌ 数据库迁移失败:", err instanceof Error ? err.message : err);
  process.exit(1);
} finally {
  client.release();
  await pool.end();
}
