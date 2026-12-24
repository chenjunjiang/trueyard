import { get as blobGet } from "@vercel/blob";
import { NextResponse } from "next/server";
import { verifyStorageAction } from "../../../../lib/r2.ts";

export const runtime = "nodejs";

/** Vercel Blob 私有模式短时签名读取端点（15 分钟过期，严禁暴露私有桶令牌）。 */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const key = url.searchParams.get("key") || "";
    const exp = Number(url.searchParams.get("exp") || "0");
    const sig = url.searchParams.get("sig") || "";
    const dl = url.searchParams.get("dl") || "";

    if (!verifyStorageAction("get", key, exp, sig, dl)) {
      return NextResponse.json({ code: "INVALID_OR_EXPIRED_URL" }, { status: 403 });
    }

    const result = await blobGet(key, { access: "private" });
    if (!result || result.statusCode !== 200 || !result.stream) {
      return NextResponse.json({ code: "NOT_FOUND" }, { status: 404 });
    }

    const headers = new Headers();
    headers.set("Content-Type", result.blob.contentType || "application/octet-stream");
    headers.set("Cache-Control", "private, max-age=300");
    if (dl) {
      headers.set("Content-Disposition", `attachment; filename="${dl.replace(/"/g, "")}"`);
    }

    return new NextResponse(result.stream, { status: 200, headers });
  } catch {
    return NextResponse.json({ code: "STORAGE_READ_FAILED" }, { status: 500 });
  }
}
