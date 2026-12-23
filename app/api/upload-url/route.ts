import { randomUUID } from "node:crypto";
import { createUploadToken, hashClientKey } from "../../../lib/auth.ts";
import { getSql } from "../../../lib/db.ts";
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  MAX_UPLOAD_BYTES,
  createPresignedUploadUrl,
} from "../../../lib/r2.ts";

const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/** 单个 IP 在 24 小时内默认最多申请预签名上传 URL 的次数。 */
const DEFAULT_UPLOAD_IP_DAILY_LIMIT = 60;

export interface UploadUrlMeta {
  ip?: string;
}

export interface UploadUrlDeps {
  createPresignedUploadUrl?: typeof createPresignedUploadUrl;
  createUploadToken?: (sourceKey: string) => string;
  checkAndRecordIpRateLimit?: (keyHash: string, now: Date) => Promise<{ allowed: boolean }>;
  generateUuid?: () => string;
  now?: () => Date;
}

export interface UploadUrlResult {
  status: number;
  body:
    | { uploadUrl: string; sourceKey: string; uploadToken: string }
    | { code: string; message: string };
}

/** 默认 IP 24h 上传签发限频实现：基于 abuse_guards 原子计数与 24h 窗口滚动重置。 */
async function defaultCheckAndRecordUploadIpRateLimit(
  keyHash: string,
  now: Date
): Promise<{ allowed: boolean }> {
  const limit = Math.max(
    1,
    Number(process.env.UPLOAD_IP_DAILY_LIMIT || DEFAULT_UPLOAD_IP_DAILY_LIMIT)
  );
  const sql = getSql();
  const windowCutoffIso = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const nowIso = now.toISOString();

  const rows = await sql`
    INSERT INTO abuse_guards (key_hash, free_count, window_start)
    VALUES (${keyHash}, 1, ${nowIso}::timestamptz)
    ON CONFLICT (key_hash)
    DO UPDATE SET
      free_count = CASE
        WHEN abuse_guards.window_start < ${windowCutoffIso}::timestamptz THEN 1
        ELSE abuse_guards.free_count + 1
      END,
      window_start = CASE
        WHEN abuse_guards.window_start < ${windowCutoffIso}::timestamptz THEN ${nowIso}::timestamptz
        ELSE abuse_guards.window_start
      END
    RETURNING free_count
  `;

  const currentCount = rows.length ? Number(rows[0].free_count) : 1;
  return { allowed: currentCount <= limit };
}

/** 从请求头中提取客户端真实 IP（兼容 Vercel / Cloudflare 代理头）。 */
function extractClientIp(req: Request): string {
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

/**
 * 处理 R2 照片直传预签名 URL 请求的核心逻辑（可独立单测）。
 * 校验 IP 限频、白名单 MIME 与 20MB 大小上限，生成 `free/tmp/<uuid>.<ext>` 临时键及 HMAC 上传凭证。
 */
export async function handleUploadUrlRequest(
  body: unknown,
  deps: UploadUrlDeps = {},
  meta: UploadUrlMeta = {}
): Promise<UploadUrlResult> {
  if (!body || typeof body !== "object") {
    return {
      status: 400,
      body: {
        code: "INVALID_REQUEST",
        message: "Please provide contentType and fileSize.",
      },
    };
  }

  const { contentType, fileSize } = body as {
    contentType?: unknown;
    fileSize?: unknown;
  };

  if (typeof contentType !== "string" || !ALLOWED_UPLOAD_MIME_TYPES.has(contentType)) {
    return {
      status: 400,
      body: {
        code: "UNSUPPORTED_FILE_TYPE",
        message: "Unsupported file type. Please upload a JPG, PNG, or WebP photo.",
      },
    };
  }

  if (typeof fileSize !== "number" || !Number.isFinite(fileSize) || fileSize <= 0) {
    return {
      status: 400,
      body: {
        code: "INVALID_FILE_SIZE",
        message: "Please provide a valid file size.",
      },
    };
  }

  if (fileSize > MAX_UPLOAD_BYTES) {
    const sizeMb = (fileSize / (1024 * 1024)).toFixed(1);
    return {
      status: 400,
      body: {
        code: "FILE_TOO_LARGE",
        message: `This photo is ${sizeMb} MB. Please upload a JPG, PNG, or WebP under 20 MB.`,
      },
    };
  }

  if (deps.checkAndRecordIpRateLimit) {
    const now = (deps.now ?? (() => new Date()))();
    const ipKeyHash = hashClientKey(`upload_ip:${meta.ip?.trim() || "unknown"}`);
    const rateLimit = await deps.checkAndRecordIpRateLimit(ipKeyHash, now);
    if (!rateLimit.allowed) {
      return {
        status: 429,
        body: {
          code: "RATE_LIMITED",
          message: "Too many upload requests from this network. Please try again later.",
        },
      };
    }
  }

  const ext = MIME_TO_EXT[contentType] ?? "jpg";
  const uuid = (deps.generateUuid ?? randomUUID)();
  const sourceKey = `free/tmp/${uuid}.${ext}`;

  const signUpload = deps.createPresignedUploadUrl ?? createPresignedUploadUrl;
  const uploadUrl = await signUpload({
    key: sourceKey,
    contentType,
    contentLength: fileSize,
  });
  const signToken = deps.createUploadToken ?? createUploadToken;
  const uploadToken = signToken(sourceKey);

  return {
    status: 200,
    body: {
      uploadUrl,
      sourceKey,
      uploadToken,
    },
  };
}

/** POST /api/upload-url：签发私有 R2 桶短时直传 PUT URL 与绑定上传凭证。 */
export async function POST(req: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json(
      { code: "INVALID_JSON", message: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  try {
    const result = await handleUploadUrlRequest(
      body,
      { checkAndRecordIpRateLimit: defaultCheckAndRecordUploadIpRateLimit },
      { ip: extractClientIp(req) }
    );
    return Response.json(result.body, { status: result.status });
  } catch {
    return Response.json(
      { code: "UPLOAD_URL_FAILED", message: "Unable to prepare upload right now. Please try again." },
      { status: 500 }
    );
  }
}
