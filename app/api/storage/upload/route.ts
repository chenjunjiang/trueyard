import { NextResponse } from "next/server";
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  MAX_UPLOAD_BYTES,
  putObjectBuffer,
  verifyStorageAction,
} from "../../../../lib/r2.ts";

export const runtime = "nodejs";

/** Vercel Blob 私有模式短时签名直传接收端点（校验 HMAC 签名、MIME 与 20MB 上限）。 */
export async function PUT(req: Request) {
  try {
    const url = new URL(req.url);
    const key = url.searchParams.get("key") || "";
    const contentType = url.searchParams.get("ct") || "";
    const expectedLen = Number(url.searchParams.get("len") || "0");
    const exp = Number(url.searchParams.get("exp") || "0");
    const sig = url.searchParams.get("sig") || "";

    if (!ALLOWED_UPLOAD_MIME_TYPES.has(contentType)) {
      return NextResponse.json({ code: "UNSUPPORTED_FILE_TYPE" }, { status: 400 });
    }
    if (!Number.isFinite(expectedLen) || expectedLen <= 0 || expectedLen > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ code: "FILE_TOO_LARGE" }, { status: 400 });
    }

    const extra = `${contentType}|${expectedLen}`;
    if (!verifyStorageAction("put", key, exp, sig, extra)) {
      return NextResponse.json({ code: "INVALID_OR_EXPIRED_UPLOAD_URL" }, { status: 403 });
    }

    const arrayBuffer = await req.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ code: "FILE_TOO_LARGE" }, { status: 400 });
    }

    await putObjectBuffer({
      key,
      body: buffer,
      contentType,
    });

    return NextResponse.json({ ok: true, key }, { status: 200 });
  } catch {
    return NextResponse.json({ code: "UPLOAD_FAILED" }, { status: 500 });
  }
}
