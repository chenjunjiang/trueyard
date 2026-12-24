import sharp from "sharp";
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  MAX_UPLOAD_BYTES,
  putObjectBuffer,
  verifyStorageAction,
} from "../../../../lib/r2.ts";

export const runtime = "nodejs";

const ALLOWED_SHARP_IMAGE_FORMATS = new Set(["jpeg", "png", "webp"]);

/** Vercel Blob 私有模式短时签名直传接收端点（校验 HMAC 签名、MIME、精确字节长度与真实图片魔数）。 */
export async function PUT(req: Request) {
  try {
    const url = new URL(req.url);
    const key = url.searchParams.get("key") || "";
    const contentType = url.searchParams.get("ct") || "";
    const expectedLen = Number(url.searchParams.get("len") || "0");
    const exp = Number(url.searchParams.get("exp") || "0");
    const sig = url.searchParams.get("sig") || "";

    if (!ALLOWED_UPLOAD_MIME_TYPES.has(contentType)) {
      return Response.json({ code: "UNSUPPORTED_FILE_TYPE" }, { status: 400 });
    }
    if (!Number.isFinite(expectedLen) || expectedLen <= 0 || expectedLen > MAX_UPLOAD_BYTES) {
      return Response.json({ code: "FILE_TOO_LARGE" }, { status: 400 });
    }

    const extra = `${contentType}|${expectedLen}`;
    if (!verifyStorageAction("put", key, exp, sig, extra)) {
      return Response.json({ code: "INVALID_OR_EXPIRED_UPLOAD_URL" }, { status: 403 });
    }

    const arrayBuffer = await req.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES) {
      return Response.json({ code: "FILE_TOO_LARGE" }, { status: 400 });
    }
    if (buffer.length !== expectedLen) {
      return Response.json({ code: "LENGTH_MISMATCH" }, { status: 400 });
    }

    let detectedFormat: string | undefined;
    try {
      const metadata = await sharp(buffer).metadata();
      detectedFormat = metadata.format;
    } catch {
      return Response.json({ code: "INVALID_IMAGE_PAYLOAD" }, { status: 400 });
    }
    if (!detectedFormat || !ALLOWED_SHARP_IMAGE_FORMATS.has(detectedFormat)) {
      return Response.json({ code: "INVALID_IMAGE_PAYLOAD" }, { status: 400 });
    }

    await putObjectBuffer({
      key,
      body: buffer,
      contentType,
    });

    return Response.json({ ok: true, key }, { status: 200 });
  } catch {
    return Response.json({ code: "UPLOAD_FAILED" }, { status: 500 });
  }
}
