import React from "react";
import sharp from "sharp";
import {
  Document,
  Image as PdfImage,
  Page,
  StyleSheet,
  Text,
  View,
  renderToBuffer,
} from "@react-pdf/renderer";
import { getSessionFromRequest } from "../../../../lib/auth.ts";
import { getSql, isValidUuid } from "../../../../lib/db.ts";
import {
  DEFAULT_SIGNED_GET_EXPIRES_SEC,
  createSignedGetUrl,
  getObjectBuffer,
  putObjectBuffer,
} from "../../../../lib/r2.ts";
import {
  type PlantItem,
  filterPlantsForZone,
  getTempRangeFForZone,
  isValidUsdaZone,
} from "../../../../lib/usda/filter.ts";

export const runtime = "nodejs";

/** 顶部必须展示的非施工图合规声明（不可修改）。 */
export const NON_CONSTRUCTION_DISCLAIMER =
  "For inspiration & nursery reference only — not a licensed landscape construction plan. Verify local HOA, setbacks, and drainage before building.";

export interface PlantGuidePdfInput {
  renderId: string;
  zipCode: string;
  usdaZone: string;
  tempRangeF?: string;
  spaceType: string;
  styleSlug: string;
  lowMaintenance: boolean;
  plants: PlantItem[];
  beforeImageBuffer?: Buffer | null;
  afterImageBuffer?: Buffer | null;
  generatedAt?: string;
}

interface RenderWithOrderRow {
  id: string;
  user_id: string;
  order_id: string | null;
  zip_code: string;
  usda_zone: string;
  space_type: string;
  style_slug: string;
  low_maintenance: boolean;
  source_r2_key: string;
  preview_r2_key: string | null;
  hd_r2_key: string | null;
  pdf_r2_key: string | null;
  order_plan_code: string | null;
  order_status: string | null;
}

/** 与 app/tokens.css 严格一致的 PDF 调色板（@react-pdf/renderer 不支持浏览器 CSS 变量） */
const PDF_PALETTE = {
  bgSurface: "#FFFFFF", // design-ok: react-pdf 不支持 CSS 变量，映射 --bg-surface
  bgCanvas: "#F7F4EE", // design-ok: react-pdf 不支持 CSS 变量，映射 --bg-canvas
  bgSubtle: "#EFEAE0", // design-ok: react-pdf 不支持 CSS 变量，映射 --bg-subtle
  inkPrimary: "#1C211D", // design-ok: react-pdf 不支持 CSS 变量，映射 --ink-primary
  inkSecondary: "#535C54", // design-ok: react-pdf 不支持 CSS 变量，映射 --ink-secondary
  sagePrimary: "#3F5743", // design-ok: react-pdf 不支持 CSS 变量，映射 --sage-primary
  sageSoft: "#E6EFE7", // design-ok: react-pdf 不支持 CSS 变量，映射 --sage-soft
  borderDefault: "#DFD8CA", // design-ok: react-pdf 不支持 CSS 变量，映射 --border-default
  statusWarn: "#9A5B13", // design-ok: react-pdf 不支持 CSS 变量，映射 --status-warn
  statusWarnBg: "#FEF6E7", // design-ok: react-pdf 不支持 CSS 变量，映射 --status-warn-bg
} as const;

const styles = StyleSheet.create({
  page: {
    paddingTop: 24,
    paddingBottom: 22,
    paddingHorizontal: 28,
    fontFamily: "Helvetica",
    fontSize: 9,
    color: PDF_PALETTE.inkPrimary,
    backgroundColor: PDF_PALETTE.bgSurface,
  },
  disclaimerBar: {
    backgroundColor: PDF_PALETTE.statusWarnBg,
    borderWidth: 1,
    borderColor: PDF_PALETTE.borderDefault,
    borderRadius: 4,
    paddingVertical: 6,
    paddingHorizontal: 9,
    marginBottom: 12,
  },
  disclaimerText: {
    fontSize: 8,
    lineHeight: 1.35,
    color: PDF_PALETTE.statusWarn,
    fontFamily: "Helvetica-Bold",
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    borderBottomWidth: 1,
    borderBottomColor: PDF_PALETTE.borderDefault,
    paddingBottom: 10,
    marginBottom: 12,
  },
  brandTitle: {
    fontSize: 16,
    fontFamily: "Helvetica-Bold",
    color: PDF_PALETTE.inkPrimary,
    marginBottom: 2,
  },
  subtitle: {
    fontSize: 9,
    color: PDF_PALETTE.inkSecondary,
  },
  metaBox: {
    alignItems: "flex-end",
  },
  zoneBadge: {
    backgroundColor: PDF_PALETTE.sageSoft,
    color: PDF_PALETTE.sagePrimary,
    fontFamily: "Helvetica-Bold",
    fontSize: 10,
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: 4,
    marginBottom: 3,
  },
  metaLine: {
    fontSize: 8,
    color: PDF_PALETTE.inkSecondary,
  },
  photoRow: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 12,
  },
  photoCard: {
    flex: 1,
    borderWidth: 1,
    borderColor: PDF_PALETTE.borderDefault,
    borderRadius: 4,
    padding: 5,
    backgroundColor: PDF_PALETTE.bgCanvas,
  },
  photoLabel: {
    fontSize: 7.5,
    fontFamily: "Helvetica-Bold",
    color: PDF_PALETTE.inkSecondary,
    marginBottom: 4,
    textTransform: "uppercase",
  },
  photoImg: {
    width: "100%",
    height: 112,
    objectFit: "cover",
    borderRadius: 3,
  },
  sectionHeading: {
    fontSize: 11,
    fontFamily: "Helvetica-Bold",
    color: PDF_PALETTE.sagePrimary,
    marginBottom: 6,
  },
  table: {
    borderWidth: 1,
    borderColor: PDF_PALETTE.borderDefault,
    borderRadius: 4,
    overflow: "hidden",
  },
  tableHeader: {
    flexDirection: "row",
    backgroundColor: PDF_PALETTE.bgSubtle,
    borderBottomWidth: 1,
    borderBottomColor: PDF_PALETTE.borderDefault,
    paddingVertical: 5,
    paddingHorizontal: 6,
  },
  tableRow: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: PDF_PALETTE.borderDefault,
    paddingVertical: 6,
    paddingHorizontal: 6,
  },
  tableRowLast: {
    borderBottomWidth: 0,
  },
  th: {
    fontSize: 7.5,
    fontFamily: "Helvetica-Bold",
    color: PDF_PALETTE.inkPrimary,
  },
  colPlant: { width: "26%", paddingRight: 5 },
  colZone: { width: "11%", paddingRight: 4 },
  colSun: { width: "12%", paddingRight: 4 },
  colSize: { width: "13%", paddingRight: 4 },
  colCare: { width: "13%", paddingRight: 4 },
  colNote: { width: "25%" },
  commonName: {
    fontSize: 8.5,
    fontFamily: "Helvetica-Bold",
    color: PDF_PALETTE.inkPrimary,
    marginBottom: 1,
  },
  scientificName: {
    fontSize: 7.5,
    fontFamily: "Helvetica-Oblique",
    color: PDF_PALETTE.inkSecondary,
  },
  cellText: {
    fontSize: 8,
    lineHeight: 1.3,
    color: PDF_PALETTE.inkPrimary,
  },
  footer: {
    position: "absolute",
    bottom: 16,
    left: 28,
    right: 28,
    borderTopWidth: 1,
    borderTopColor: PDF_PALETTE.borderDefault,
    paddingTop: 6,
    flexDirection: "row",
    justifyContent: "space-between",
  },
  footerText: {
    fontSize: 7.5,
    color: PDF_PALETTE.inkSecondary,
  },
});

function formatSpaceLabel(spaceType: string): string {
  return spaceType
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatSunLabel(sun: PlantItem["sun"]): string {
  if (sun === "full_sun") return "Full Sun";
  if (sun === "part_shade") return "Part Shade";
  return "Shade";
}

function formatZoneRange(minZone: number, maxZone: number): string {
  const fmt = (n: number) => (Number.isInteger(n) ? `${n}a` : `${Math.floor(n)}b`);
  return `${fmt(minZone)} - ${fmt(maxZone)}`;
}

function formatCareTags(plant: PlantItem): string {
  const tags: string[] = [];
  if (plant.lowMaintenance) tags.push("Low Maint.");
  if (plant.droughtTolerant) tags.push("Drought Tol.");
  return tags.length ? tags.join("\n") : "Standard";
}

/** 清理可能混入的美元符号，确保 PDF 绝不包含任何造价或货币估算。 */
function stripCurrencySymbols(value: string): string {
  return value.replace(/\$/g, "");
}

/**
 * 将图片 Buffer 转为 @react-pdf/renderer 可直接嵌入的 data URI；
 * 对非 JPEG/PNG 格式（如 WebP）使用 sharp 自动转码为 JPEG 兜底，避免 PDF 渲染崩溃。
 */
async function toDataUri(buf: Buffer | null | undefined): Promise<string | null> {
  if (!buf || buf.length === 0) return null;
  const isPng =
    buf.length >= 4 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47;
  if (isPng) {
    return `data:image/png;base64,${buf.toString("base64")}`;
  }

  const isJpeg =
    buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (isJpeg) {
    return `data:image/jpeg;base64,${buf.toString("base64")}`;
  }

  const converted = await sharp(buf).jpeg({ quality: 88 }).toBuffer();
  return `data:image/jpeg;base64,${converted.toString("base64")}`;
}

/**
 * 纯 Node 渲染 1 页 USDA 本地植物参考清单 PDF Buffer（零 Chromium 依赖）。
 * 严禁包含任何美元符号或造价估算，顶部固定展示非施工图合规声明。
 */
export async function renderPlantGuidePdfBuffer(
  input: PlantGuidePdfInput
): Promise<Buffer> {
  const normalizedZone = input.usdaZone.trim().toLowerCase();
  const tempRange =
    input.tempRangeF ??
    (isValidUsdaZone(normalizedZone) ? getTempRangeFForZone(normalizedZone) : "");
  const plants = input.plants.slice(0, 6);
  const [beforeUri, afterUri] = await Promise.all([
    toDataUri(input.beforeImageBuffer),
    toDataUri(input.afterImageBuffer),
  ]);
  const dateLabel = (input.generatedAt ?? new Date().toISOString()).slice(0, 10);

  const doc = React.createElement(
    Document,
    {
      title: `TrueYard USDA Zone ${input.usdaZone.toUpperCase()} Plant Reference Guide`,
      author: "TrueYard",
      subject: "USDA Plant Hardiness Reference Guide",
    },
    React.createElement(
      Page,
      { size: "LETTER", style: styles.page, wrap: false },
      // 1. 顶部非施工图声明
      React.createElement(
        View,
        { style: styles.disclaimerBar },
        React.createElement(Text, { style: styles.disclaimerText }, NON_CONSTRUCTION_DISCLAIMER)
      ),
      // 2. 头部摘要栏
      React.createElement(
        View,
        { style: styles.headerRow },
        React.createElement(
          View,
          null,
          React.createElement(Text, { style: styles.brandTitle }, "TrueYard Plant Reference Guide"),
          React.createElement(
            Text,
            { style: styles.subtitle },
            stripCurrencySymbols(
              `${formatSpaceLabel(input.spaceType)} · ${formatSpaceLabel(input.styleSlug)}${
                input.lowMaintenance ? " · Low-Maintenance Priority" : ""
              }`
            )
          )
        ),
        React.createElement(
          View,
          { style: styles.metaBox },
          React.createElement(
            Text,
            { style: styles.zoneBadge },
            `USDA Zone ${input.usdaZone.toUpperCase()}`
          ),
          React.createElement(
            Text,
            { style: styles.metaLine },
            `ZIP ${stripCurrencySymbols(input.zipCode)}${tempRange ? ` (${tempRange})` : ""}`
          )
        )
      ),
      // 3. Before / After 对比图（有图时展示）
      beforeUri || afterUri
        ? React.createElement(
            View,
            { style: styles.photoRow },
            beforeUri
              ? React.createElement(
                  View,
                  { style: styles.photoCard },
                  React.createElement(Text, { style: styles.photoLabel }, "Before (Original Yard)"),
                  React.createElement(PdfImage, { src: beforeUri, style: styles.photoImg })
                )
              : null,
            afterUri
              ? React.createElement(
                  View,
                  { style: styles.photoCard },
                  React.createElement(Text, { style: styles.photoLabel }, "After (TrueYard Concept)"),
                  React.createElement(PdfImage, { src: afterUri, style: styles.photoImg })
                )
              : null
          )
        : null,
      // 4. 植物参考表
      React.createElement(
        Text,
        { style: styles.sectionHeading },
        `Zone-Matched Nursery Plant List (${plants.length} Verified Selections)`
      ),
      React.createElement(
        View,
        { style: styles.table },
        React.createElement(
          View,
          { style: styles.tableHeader },
          React.createElement(Text, { style: [styles.th, styles.colPlant] }, "Plant Name"),
          React.createElement(Text, { style: [styles.th, styles.colZone] }, "Zones"),
          React.createElement(Text, { style: [styles.th, styles.colSun] }, "Sun"),
          React.createElement(Text, { style: [styles.th, styles.colSize] }, "Mature Size"),
          React.createElement(Text, { style: [styles.th, styles.colCare] }, "Care"),
          React.createElement(Text, { style: [styles.th, styles.colNote] }, "Nursery Notes")
        ),
        ...plants.map((plant, idx) =>
          React.createElement(
            View,
            {
              key: plant.id,
              style:
                idx === plants.length - 1
                  ? [styles.tableRow, styles.tableRowLast]
                  : styles.tableRow,
            },
            React.createElement(
              View,
              { style: styles.colPlant },
              React.createElement(
                Text,
                { style: styles.commonName },
                stripCurrencySymbols(plant.commonName)
              ),
              React.createElement(
                Text,
                { style: styles.scientificName },
                stripCurrencySymbols(plant.scientificName)
              )
            ),
            React.createElement(
              Text,
              { style: [styles.cellText, styles.colZone] },
              formatZoneRange(plant.minZone, plant.maxZone)
            ),
            React.createElement(
              Text,
              { style: [styles.cellText, styles.colSun] },
              formatSunLabel(plant.sun)
            ),
            React.createElement(
              Text,
              { style: [styles.cellText, styles.colSize] },
              `H: ${plant.matureHeightFt} ft\nW: ${plant.matureSpreadFt} ft`
            ),
            React.createElement(
              Text,
              { style: [styles.cellText, styles.colCare] },
              formatCareTags(plant)
            ),
            React.createElement(
              Text,
              { style: [styles.cellText, styles.colNote] },
              stripCurrencySymbols(plant.note)
            )
          )
        )
      ),
      // 5. 页脚
      React.createElement(
        View,
        { style: styles.footer },
        React.createElement(
          Text,
          { style: styles.footerText },
          `Reference ID: ${stripCurrencySymbols(input.renderId)} · Generated ${dateLabel}`
        ),
        React.createElement(
          Text,
          { style: styles.footerText },
          "USDA 2023 Plant Hardiness Zone Reference · No cost estimates included"
        )
      )
    )
  );

  const output = await renderToBuffer(doc);
  return Buffer.isBuffer(output) ? output : Buffer.from(output);
}

async function tryFetchImageBuffer(key: string | null): Promise<Buffer | null> {
  if (!key) return null;
  try {
    return await getObjectBuffer(key);
  } catch {
    return null;
  }
}

/**
 * GET /api/pdf/[renderId]
 * 仅允许登录的 Complete ($19.99) 已支付订单属主下载 USDA 植物参考清单 PDF。
 */
export async function GET(
  req: Request,
  context: { params: Promise<{ renderId: string }> }
) {
  try {
    const { renderId } = await context.params;
    if (!isValidUuid(renderId)) {
      return Response.json(
        { code: "INVALID_RENDER_ID", message: "Invalid render ID." },
        { status: 400 }
      );
    }

    const session = getSessionFromRequest(req);
    if (!session) {
      return Response.json(
        { code: "UNAUTHORIZED", message: "Please sign in to download your plant reference guide." },
        { status: 401 }
      );
    }

    const sql = getSql();
    const rows = (await sql`
      SELECT
        r.id,
        r.user_id,
        r.order_id,
        r.zip_code,
        r.usda_zone,
        r.space_type,
        r.style_slug,
        r.low_maintenance,
        r.source_r2_key,
        r.preview_r2_key,
        r.hd_r2_key,
        r.pdf_r2_key,
        o.plan_code AS order_plan_code,
        o.status AS order_status
      FROM renders r
      LEFT JOIN orders o ON o.id = r.order_id
      WHERE r.id = ${renderId}
        AND r.deleted_at IS NULL
      LIMIT 1
    `) as RenderWithOrderRow[];

    if (!rows.length) {
      return Response.json(
        { code: "NOT_FOUND", message: "Design not found or has expired." },
        { status: 404 }
      );
    }

    const render = rows[0];
    if (render.user_id !== session.userId) {
      return Response.json(
        { code: "FORBIDDEN", message: "You do not have permission to access this design." },
        { status: 403 }
      );
    }

    if (render.order_plan_code !== "complete_1999" || render.order_status !== "paid") {
      return Response.json(
        {
          code: "COMPLETE_PLAN_REQUIRED",
          message: "USDA Plant Reference PDF is included with the Complete Project Pack.",
        },
        { status: 403 }
      );
    }

    const downloadFilename = `trueyard-zone-${render.usda_zone}-plant-guide.pdf`;

    // 已生成过 PDF 时直接复用 R2 缓存并签发 15 分钟短时下载链接
    if (render.pdf_r2_key) {
      const downloadUrl = await createSignedGetUrl(render.pdf_r2_key, {
        expiresInSec: DEFAULT_SIGNED_GET_EXPIRES_SEC,
        downloadFilename,
      });
      return Response.json({
        downloadUrl,
        cached: true,
        expiresInSec: DEFAULT_SIGNED_GET_EXPIRES_SEC,
      });
    }

    const plants = filterPlantsForZone({
      usdaZone: render.usda_zone,
      spaceType: render.space_type,
      styleSlug: render.style_slug,
      lowMaintenance: render.low_maintenance,
      limit: 6,
    });

    const [beforeImageBuffer, afterImageBuffer] = await Promise.all([
      tryFetchImageBuffer(render.source_r2_key),
      tryFetchImageBuffer(render.hd_r2_key ?? render.preview_r2_key),
    ]);

    const pdfBuffer = await renderPlantGuidePdfBuffer({
      renderId: render.id,
      zipCode: render.zip_code,
      usdaZone: render.usda_zone,
      spaceType: render.space_type,
      styleSlug: render.style_slug,
      lowMaintenance: render.low_maintenance,
      plants,
      beforeImageBuffer,
      afterImageBuffer,
    });

    const pdfKey = `paid/${render.user_id}/${render.id}_plant_guide.pdf`;
    await putObjectBuffer({
      key: pdfKey,
      body: pdfBuffer,
      contentType: "application/pdf",
      cacheControl: "private, max-age=86400",
    });

    await sql`
      UPDATE renders
      SET pdf_r2_key = ${pdfKey},
          updated_at = NOW()
      WHERE id = ${render.id}
    `;

    const downloadUrl = await createSignedGetUrl(pdfKey, {
      expiresInSec: DEFAULT_SIGNED_GET_EXPIRES_SEC,
      downloadFilename,
    });

    return Response.json({
      downloadUrl,
      cached: false,
      expiresInSec: DEFAULT_SIGNED_GET_EXPIRES_SEC,
    });
  } catch (err) {
    console.error("[GET /api/pdf/[renderId]] Failed to generate plant guide PDF:", err);
    return Response.json(
      {
        code: "PDF_GENERATION_FAILED",
        message: "Unable to generate your plant reference guide right now. Please try again.",
      },
      { status: 500 }
    );
  }
}
