import { createHmac, timingSafeEqual } from "node:crypto";
import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  copy as blobCopy,
  del as blobDel,
  get as blobGet,
  head as blobHead,
  list as blobList,
  put as blobPut,
} from "@vercel/blob";
import sharp from "sharp";

export const ALLOWED_UPLOAD_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB
export const DEFAULT_SIGNED_GET_EXPIRES_SEC = 900; // 15 分钟短时签名 URL

interface R2Config {
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}

let cachedClient: S3Client | null = null;
let cachedEndpoint = "";

function readR2Config(): R2Config | null {
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const endpoint =
    process.env.R2_ENDPOINT?.trim() ||
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : "");
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim() || "";
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim() || "";
  const bucket = process.env.R2_BUCKET_NAME?.trim() || "";

  if (!endpoint || !accessKeyId || !secretAccessKey || !bucket) {
    return null;
  }
  return { endpoint, accessKeyId, secretAccessKey, bucket };
}

function isVercelBlobMode(): boolean {
  return !readR2Config() && Boolean(process.env.BLOB_READ_WRITE_TOKEN?.trim());
}

function requireR2Config(): R2Config {
  const cfg = readR2Config();
  if (!cfg) {
    throw new Error(
      "Object storage is not configured. Configure Cloudflare R2 (R2_ENDPOINT/R2_ACCESS_KEY_ID/R2_SECRET_ACCESS_KEY/R2_BUCKET_NAME) or Vercel Blob (BLOB_READ_WRITE_TOKEN)."
    );
  }
  return cfg;
}

function getStorageSigningSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim() || process.env.BLOB_READ_WRITE_TOKEN?.trim();
  if (!secret) {
    throw new Error("SESSION_SECRET or BLOB_READ_WRITE_TOKEN is required for signed storage URLs.");
  }
  return secret;
}

/** 为 Vercel Blob 私有代理端点签发短时 HMAC 签名。 */
export function signStorageAction(
  action: "put" | "get",
  key: string,
  expUnixSec: number,
  extra = ""
): string {
  const payload = `${action}\n${key}\n${expUnixSec}\n${extra}`;
  return createHmac("sha256", getStorageSigningSecret())
    .update(payload)
    .digest("base64url");
}

/** 校验 Vercel Blob 私有代理端点的短时 HMAC 签名与有效期。 */
export function verifyStorageAction(
  action: "put" | "get",
  key: string,
  expUnixSec: number,
  sig: string,
  extra = ""
): boolean {
  if (!key || !sig || !Number.isFinite(expUnixSec)) return false;
  if (Math.floor(Date.now() / 1000) > expUnixSec) return false;
  try {
    const expected = signStorageAction(action, key, expUnixSec, extra);
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/** 获取 Cloudflare R2 私有桶 S3 客户端单例。 */
export function getR2Client(): { client: S3Client; bucket: string } {
  const cfg = requireR2Config();
  if (!cachedClient || cachedEndpoint !== cfg.endpoint) {
    cachedClient = new S3Client({
      region: "auto",
      endpoint: cfg.endpoint,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
    });
    cachedEndpoint = cfg.endpoint;
  }
  return { client: cachedClient, bucket: cfg.bucket };
}

/** 签发直传对象存储的短时预签名 PUT URL（优先 R2，未配 R2 时自动走 Vercel Blob 私有签名端点）。 */
export async function createPresignedUploadUrl(input: {
  key: string;
  contentType: string;
  contentLength: number;
  expiresInSec?: number;
}): Promise<string> {
  if (!ALLOWED_UPLOAD_MIME_TYPES.has(input.contentType)) {
    throw new Error(`Unsupported content type: ${input.contentType}`);
  }
  if (input.contentLength <= 0 || input.contentLength > MAX_UPLOAD_BYTES) {
    throw new Error(`Invalid file size: ${input.contentLength}`);
  }

  if (isVercelBlobMode()) {
    const exp = Math.floor(Date.now() / 1000) + (input.expiresInSec ?? 300);
    const extra = `${input.contentType}|${input.contentLength}`;
    const sig = signStorageAction("put", input.key, exp, extra);
    const params = new URLSearchParams({
      key: input.key,
      ct: input.contentType,
      len: String(input.contentLength),
      exp: String(exp),
      sig,
    });
    return `/api/storage/upload?${params.toString()}`;
  }

  const { client, bucket } = getR2Client();
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: input.key,
    ContentType: input.contentType,
    ContentLength: input.contentLength,
  });
  return getSignedUrl(client, command, {
    expiresIn: input.expiresInSec ?? 300,
  });
}

/** 签发私有对象的 15 分钟短时签名 GET URL（可选触发浏览器下载文件名）。 */
export async function createSignedGetUrl(
  key: string,
  options?: { expiresInSec?: number; downloadFilename?: string }
): Promise<string> {
  if (isVercelBlobMode()) {
    const exp = Math.floor(Date.now() / 1000) + (options?.expiresInSec ?? DEFAULT_SIGNED_GET_EXPIRES_SEC);
    const dl = options?.downloadFilename ? options.downloadFilename.replace(/"/g, "") : "";
    const sig = signStorageAction("get", key, exp, dl);
    const params = new URLSearchParams({
      key,
      exp: String(exp),
      sig,
    });
    if (dl) params.set("dl", dl);
    return `/api/storage/file?${params.toString()}`;
  }

  const { client, bucket } = getR2Client();
  const command = new GetObjectCommand({
    Bucket: bucket,
    Key: key,
    ...(options?.downloadFilename
      ? {
          ResponseContentDisposition: `attachment; filename="${options.downloadFilename.replace(/"/g, "")}"`,
        }
      : {}),
  });
  return getSignedUrl(client, command, {
    expiresIn: options?.expiresInSec ?? DEFAULT_SIGNED_GET_EXPIRES_SEC,
  });
}

/** 读取私有对象为 Buffer（用于服务端剥 EXIF、调用生图与生成水印）。 */
export async function getObjectBuffer(key: string): Promise<Buffer> {
  if (isVercelBlobMode()) {
    const result = await blobGet(key, { access: "private" });
    if (!result || result.statusCode !== 200 || !result.stream) {
      throw new Error(`Private blob not found for key: ${key}`);
    }
    const arrayBuffer = await new Response(result.stream).arrayBuffer();
    return Buffer.from(arrayBuffer);
  }

  const { client, bucket } = getR2Client();
  const response = await client.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
    })
  );
  if (!response.Body) {
    throw new Error(`R2 object body is empty for key: ${key}`);
  }
  const bytes = await response.Body.transformToByteArray();
  return Buffer.from(bytes);
}

/** 上传 Buffer 到私有存储。 */
export async function putObjectBuffer(input: {
  key: string;
  body: Buffer;
  contentType: string;
  cacheControl?: string;
}): Promise<void> {
  if (isVercelBlobMode()) {
    await blobPut(input.key, input.body, {
      access: "private",
      contentType: input.contentType,
      addRandomSuffix: false,
      allowOverwrite: true,
    });
    return;
  }

  const { client, bucket } = getR2Client();
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: input.key,
      Body: input.body,
      ContentType: input.contentType,
      CacheControl: input.cacheControl ?? "private, max-age=3600",
    })
  );
}

/**
 * 复制对象并执行 HEAD 校验，确保 free/ 到 paid/ 迁移原子可验证。
 */
export async function copyObjectWithVerify(
  sourceKey: string,
  destinationKey: string
): Promise<{ verified: boolean; contentLength: number }> {
  if (isVercelBlobMode()) {
    await blobCopy(sourceKey, destinationKey, {
      access: "private",
      addRandomSuffix: false,
    });
    const meta = await blobHead(destinationKey);
    return {
      verified: Boolean(meta.size && meta.size > 0),
      contentLength: Number(meta.size ?? 0),
    };
  }

  const { client, bucket } = getR2Client();
  await client.send(
    new CopyObjectCommand({
      Bucket: bucket,
      CopySource: `${bucket}/${encodeURIComponent(sourceKey).replace(/%2F/g, "/")}`,
      Key: destinationKey,
    })
  );
  const head = await client.send(
    new HeadObjectCommand({
      Bucket: bucket,
      Key: destinationKey,
    })
  );
  return {
    verified: Boolean(head.ContentLength && head.ContentLength > 0),
    contentLength: Number(head.ContentLength ?? 0),
  };
}

/** 批量删除指定对象键列表。 */
export async function deleteObjectKeys(keys: string[]): Promise<number> {
  const uniqueKeys = [...new Set(keys.filter(Boolean))];
  if (!uniqueKeys.length) return 0;

  if (isVercelBlobMode()) {
    await blobDel(uniqueKeys);
    return uniqueKeys.length;
  }

  const { client, bucket } = getR2Client();
  let deleted = 0;
  for (let i = 0; i < uniqueKeys.length; i += 1000) {
    const chunk = uniqueKeys.slice(i, i + 1000);
    await client.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: {
          Objects: chunk.map((Key) => ({ Key })),
          Quiet: true,
        },
      })
    );
    deleted += chunk.length;
  }
  return deleted;
}

/** 列出指定前缀下早于 olderThanMs（毫秒）的对象键，用于清理 free/tmp/ 孤儿临时文件。 */
export async function listObjectsOlderThan(
  prefix: string,
  olderThanMs: number
): Promise<string[]> {
  if (!prefix || prefix === "/") {
    throw new Error("Refusing to list storage objects with empty or root prefix.");
  }
  const cutoffMs = Date.now() - Math.max(0, olderThanMs);
  const results: string[] = [];

  if (isVercelBlobMode()) {
    let cursor: string | undefined;
    do {
      const page = await blobList({ prefix, cursor, limit: 1000 });
      for (const blob of page.blobs) {
        const uploadedAtMs = new Date(blob.uploadedAt).getTime();
        if (Number.isFinite(uploadedAtMs) && uploadedAtMs < cutoffMs) {
          results.push(blob.pathname);
        }
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return results;
  }

  const { client, bucket } = getR2Client();
  let continuationToken: string | undefined;
  do {
    const list = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      })
    );
    for (const item of list.Contents ?? []) {
      if (!item.Key || !item.LastModified) continue;
      if (item.LastModified.getTime() < cutoffMs) {
        results.push(item.Key);
      }
    }
    continuationToken = list.IsTruncated ? list.NextContinuationToken : undefined;
  } while (continuationToken);

  return results;
}

/** 按前缀列出并彻底清空私有存储对象（用于用户 DELETE 二次确认永久删图）。 */
export async function deleteObjectsByPrefix(prefix: string): Promise<number> {
  if (!prefix || prefix === "/") {
    throw new Error("Refusing to delete storage objects with empty or root prefix.");
  }

  if (isVercelBlobMode()) {
    let cursor: string | undefined;
    let totalDeleted = 0;
    do {
      const page = await blobList({ prefix, cursor, limit: 1000 });
      const urls = page.blobs.map((b) => b.url);
      if (urls.length) {
        await blobDel(urls);
        totalDeleted += urls.length;
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return totalDeleted;
  }

  const { client, bucket } = getR2Client();
  let continuationToken: string | undefined;
  let totalDeleted = 0;

  do {
    const list = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      })
    );
    const keys = (list.Contents ?? [])
      .map((item) => item.Key)
      .filter((key): key is string => Boolean(key));
    if (keys.length) {
      totalDeleted += await deleteObjectKeys(keys);
    }
    continuationToken = list.IsTruncated ? list.NextContinuationToken : undefined;
  } while (continuationToken);

  return totalDeleted;
}

/**
 * 上传后立即剥离 EXIF / GPS 元数据并按原拍摄方向自动旋转矫正，
 * 限制长边 ≤ 2048px JPEG 后再发送给上游视觉生图供应商，保护房主隐私。
 */
export async function stripExifMetadata(inputBuffer: Buffer): Promise<Buffer> {
  return sharp(inputBuffer)
    .rotate()
    .resize({
      width: 2048,
      height: 2048,
      fit: "inside",
      withoutEnlargement: true,
    })
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();
}

/**
 * 生成 768px 宽免费预览图并叠加右下角轻水印角标（严禁糊死画面中心）。
 */
export async function createWatermarkedPreview(
  inputBuffer: Buffer,
  label = "TrueYard Preview"
): Promise<Buffer> {
  const resized = await sharp(inputBuffer)
    .rotate()
    .resize({ width: 768, withoutEnlargement: true })
    .jpeg({ quality: 84, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });

  const width = resized.info.width || 768;
  const height = resized.info.height || 576;
  const safeLabel = label.replace(/[<>&"']/g, "");
  const pillW = Math.min(220, Math.max(156, safeLabel.length * 10 + 28));
  const pillH = 30;
  const x = Math.max(12, width - pillW - 14);
  const y = Math.max(12, height - pillH - 14);

  const svg = Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <rect x="${x}" y="${y}" width="${pillW}" height="${pillH}" rx="15" fill="rgba(28,33,29,0.52)" />
      <text x="${x + pillW / 2}" y="${y + 20}" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="600" fill="rgba(255,255,255,0.88)">${safeLabel}</text>
    </svg>`
  );

  return sharp(resized.data)
    .composite([{ input: svg, top: 0, left: 0 }])
    .jpeg({ quality: 84, mozjpeg: true })
    .toBuffer();
}
