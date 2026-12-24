import { NextResponse } from "next/server";
import { getSql } from "../../../lib/db.ts";

export interface HealthCheckDeps {
  pingDb?: () => Promise<void>;
}

async function defaultPingDb(): Promise<void> {
  const sql = getSql();
  await sql`SELECT 1 AS ok`;
}

/** 真实探测数据库依赖的健康检查核心函数（连不通必须返回 503）。 */
export async function handleHealthCheck(deps: HealthCheckDeps = {}): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
  const pingDb = deps.pingDb ?? defaultPingDb;
  const startedAt = Date.now();
  try {
    await pingDb();
    return {
      status: 200,
      body: {
        ok: true,
        db: "ok",
        latencyMs: Date.now() - startedAt,
        timestamp: new Date().toISOString(),
      },
    };
  } catch {
    return {
      status: 503,
      body: {
        ok: false,
        db: "unreachable",
        timestamp: new Date().toISOString(),
      },
    };
  }
}

export async function GET() {
  const result = await handleHealthCheck();
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}
