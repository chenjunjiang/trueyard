import { randomUUID } from "node:crypto";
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

export interface UploadUrlDeps {
  createPresignedUploadUrl?: typeof createPresignedUploadUrl;
  generateUuid?: () => string;
}

export interface UploadUrlResult {
  status: number;
  body:
    | { uploadUrl: string; sourceKey: string }
    | { code: string; message: string };
}

/**
 * 处理 R2 照片直传预签名 URL 请求的核心逻辑（可独立单测）。
 * 校验白名单 MIME 与 20MB 大小上限，生成 `free/tmp/<uuid>.<ext>` 临时键。
 */
export async function handleUploadUrlRequest(
  body: unknown,
  deps: UploadUrlDeps = {}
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

  const ext = MIME_TO_EXT[contentType] ?? "jpg";
  const uuid = (deps.generateUuid ?? randomUUID)();
  const sourceKey = `free/tmp/${uuid}.${ext}`;

  const signUpload = deps.createPresignedUploadUrl ?? createPresignedUploadUrl;
  const uploadUrl = await signUpload({
    key: sourceKey,
    contentType,
    contentLength: fileSize,
  });

  return {
    status: 200,
    body: {
      uploadUrl,
      sourceKey,
    },
  };
}

/** POST /api/upload-url：签发私有 R2 桶短时直传 PUT URL。 */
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
    const result = await handleUploadUrlRequest(body);
    return Response.json(result.body, { status: result.status });
  } catch {
    return Response.json(
      { code: "UPLOAD_URL_FAILED", message: "Unable to prepare upload right now. Please try again." },
      { status: 500 }
    );
  }
}
