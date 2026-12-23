import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inflateSync } from "node:zlib";
import sharp from "sharp";
import {
  type PlantItem,
  filterPlantsForZone,
  isValidUsdaZone,
  lookupUsdaZoneByZip,
  zoneToNumber,
} from "../lib/usda/filter.ts";
import {
  NON_CONSTRUCTION_DISCLAIMER,
  renderPlantGuidePdfBuffer,
} from "../app/api/pdf/[renderId]/route.ts";

/** 解码 PDF WinAnsi 十六进制字符串（含 0x97 em-dash）。 */
function decodePdfHex(hex: string): string {
  const bytes = Buffer.from(hex, "hex");
  let out = "";
  for (const b of bytes) {
    if (b === 0x97) {
      out += "—";
    } else {
      out += String.fromCharCode(b);
    }
  }
  return out;
}

/** 解压 PDF 中的所有 FlateDecode 内容流并还原 BT...ET 文本指令，用于验证真实渲染出的文字内容。 */
function extractPdfReadableText(pdfBuffer: Buffer): string {
  const rawChunks: string[] = [pdfBuffer.toString("latin1")];
  const decodedLines: string[] = [];
  const streamToken = Buffer.from("stream");
  const endstreamToken = Buffer.from("endstream");

  let cursor = 0;
  while (cursor < pdfBuffer.length) {
    const start = pdfBuffer.indexOf(streamToken, cursor);
    if (start === -1) break;
    let dataStart = start + streamToken.length;
    if (pdfBuffer[dataStart] === 0x0d && pdfBuffer[dataStart + 1] === 0x0a) {
      dataStart += 2;
    } else if (pdfBuffer[dataStart] === 0x0a) {
      dataStart += 1;
    }
    const end = pdfBuffer.indexOf(endstreamToken, dataStart);
    if (end === -1) break;

    const rawStream = pdfBuffer.subarray(dataStart, end);
    try {
      const inflated = inflateSync(rawStream).toString("latin1");
      rawChunks.push(inflated);

      const textBlocks = inflated.match(/BT[\s\S]*?ET/g) ?? [];
      for (const block of textBlocks) {
        const hexParts = block.match(/<([0-9a-fA-F]+)>/g) ?? [];
        if (hexParts.length > 0) {
          decodedLines.push(hexParts.map((part) => decodePdfHex(part.slice(1, -1))).join(""));
        }
      }
    } catch {
      // 非 zlib 压缩流（如嵌入图片或明文流）忽略解压异常
    }
    cursor = end + endstreamToken.length;
  }

  return `${rawChunks.join("\n")}\n${decodedLines.join("\n")}`;
}

test("美国高频 5 位邮编查询 USDA 气候带精确无误", () => {
  const cases: Array<[string, string]> = [
    ["78704", "8b"],
    ["55401", "4b"],
    ["90210", "10a"],
    ["10001", "7b"],
    ["98101", "8b"],
    ["85001", "9b"],
    ["60601", "6a"],
    ["33101", "11a"],
    ["80202", "5b"],
    ["30301", "8a"],
  ];

  for (const [zip, expectedZone] of cases) {
    const result = lookupUsdaZoneByZip(zip);
    assert.ok(result, `邮编 ${zip} 应成功匹配`);
    assert.equal(result.zip, zip);
    assert.equal(result.zone, expectedZone, `邮编 ${zip} 气候带应为 ${expectedZone}`);
    assert.ok(result.tempRangeF.includes("°F"), `邮编 ${zip} 应包含华氏低温区间`);
  }

  // 验证 3 位前缀兜底（不在 exact 表中的合法邮编）
  const fallback = lookupUsdaZoneByZip("78799");
  assert.ok(fallback, "78799 应通过 787 前缀回退匹配");
  assert.equal(fallback.zone, "8b");
});

test("非法或未分配的邮编返回 null，气候带数值换算准确", () => {
  const invalidZips = ["", "1234", "123456", "abcde", "00000", "00123", "09001", "96201"];
  for (const bad of invalidZips) {
    assert.equal(lookupUsdaZoneByZip(bad), null, `非法邮编 ${bad} 应返回 null`);
  }

  assert.equal(isValidUsdaZone("4b"), true);
  assert.equal(isValidUsdaZone("8b"), true);
  assert.equal(isValidUsdaZone("12a"), false);
  assert.equal(isValidUsdaZone("invalid"), false);

  assert.equal(zoneToNumber("4a"), 4.0);
  assert.equal(zoneToNumber("4b"), 4.5);
  assert.equal(zoneToNumber("8b"), 8.5);
  assert.equal(zoneToNumber("11b"), 11.5);
});

test("55401 (Zone 4b) 筛选植物严格排除耐寒下限高于 4.5 的热带与亚热带植物", () => {
  const lookup = lookupUsdaZoneByZip("55401");
  assert.ok(lookup);
  assert.equal(lookup.zone, "4b");

  const plants = filterPlantsForZone({
    usdaZone: lookup.zone,
    spaceType: "backyard",
    styleSlug: "tropical",
    lowMaintenance: true,
    limit: 20,
  });

  assert.ok(plants.length >= 6, "Zone 4b 应至少返回 6 种耐寒植物");
  for (const plant of plants) {
    assert.ok(
      plant.minZone <= 4.5 && 4.5 <= plant.maxZone,
      `植物 ${plant.commonName} (${plant.minZone}-${plant.maxZone}) 不符合 Zone 4b (4.5)`
    );
    assert.ok(
      !/palm|bougainvillea|bird of paradise|hibiscus|plumeria|agave/i.test(plant.commonName),
      `Zone 4b 严禁出现热带植物: ${plant.commonName}`
    );
  }
});

test("全量 plants.json 满足 60-150 种规模且严禁包含任何美元符号或价格字段", () => {
  const raw = readFileSync(resolve(process.cwd(), "lib/usda/plants.json"), "utf8");
  const parsed = JSON.parse(raw) as PlantItem[];

  assert.ok(
    parsed.length >= 60 && parsed.length <= 150,
    `植物数量应在 60-150 之间，当前为 ${parsed.length}`
  );
  assert.equal(raw.includes("$"), false, "plants.json 严禁出现任何美元符号 $");

  const forbiddenKeyRe = /(price|cost|budget|usd|dollar)/i;
  const seenIds = new Set<string>();
  for (const item of parsed) {
    assert.ok(!seenIds.has(item.id), `存在重复植物 id: ${item.id}`);
    seenIds.add(item.id);
    assert.ok(item.minZone >= 3 && item.maxZone <= 11.5 && item.minZone <= item.maxZone);
    for (const key of Object.keys(item)) {
      assert.equal(forbiddenKeyRe.test(key), false, `plants.json 禁止包含价格/造价字段: ${key}`);
    }
  }
});

test("真实调用 @react-pdf/renderer 渲染 1 页 PDF Buffer：合法、含非施工图声明且无美元造价", async () => {
  const plants = filterPlantsForZone({
    usdaZone: "8b",
    spaceType: "backyard",
    styleSlug: "native-cottage",
    lowMaintenance: true,
    limit: 6,
  });
  assert.equal(plants.length, 6);

  const pdfBuffer = await renderPlantGuidePdfBuffer({
    renderId: "550e8400-e29b-41d4-a716-446655440000",
    zipCode: "78704",
    usdaZone: "8b",
    spaceType: "backyard",
    styleSlug: "native-cottage",
    lowMaintenance: true,
    plants,
  });

  assert.ok(Buffer.isBuffer(pdfBuffer), "应返回 Node Buffer");
  assert.ok(pdfBuffer.length > 1000, "生成的 PDF 不应为空");
  assert.equal(pdfBuffer.subarray(0, 5).toString("ascii"), "%PDF-", "PDF 必须以 %PDF- 开头");

  const extracted = extractPdfReadableText(pdfBuffer);

  // 校验单页 PDF（/Count 1）
  assert.match(extracted, /\/Count\s+1\b/, "植物参考清单必须为 1 页 PDF");

  // 校验非施工图声明核心文案完整渲染（PDF 文本可能按行拆分为多个 TJ 片段，逐段校验）
  const requiredPhrases = [
    "For inspiration & nursery reference only",
    "not a licensed landscape construction plan.",
    "Verify local HOA, setbacks, and drainage before building.",
    "USDA Zone 8B",
    "78704",
  ];
  for (const phrase of requiredPhrases) {
    assert.ok(
      extracted.includes(phrase),
      `PDF 渲染内容缺少必要声明或字段: ${phrase}`
    );
  }
  assert.ok(NON_CONSTRUCTION_DISCLAIMER.includes("Verify local HOA, setbacks, and drainage before building."));

  // 校验解压后的文本指令中不包含任何美元价格（如 $9.99 / $19.99 / $50）
  assert.equal(/\$\s*\d/.test(extracted), false, "PDF 严禁包含任何美元金额或造价估算");

  // 校验 WebP 源图自动通过 sharp 兜底转码为 JPEG 嵌入 PDF，不崩溃
  const webpBuf = await sharp({
    create: { width: 120, height: 90, channels: 3, background: { r: 80, g: 120, b: 70 } },
  })
    .webp({ quality: 80 })
    .toBuffer();

  const pdfWithWebp = await renderPlantGuidePdfBuffer({
    renderId: "550e8400-e29b-41d4-a716-446655440001",
    zipCode: "78704",
    usdaZone: "8b",
    spaceType: "backyard",
    styleSlug: "native-cottage",
    lowMaintenance: true,
    plants,
    beforeImageBuffer: webpBuf,
    afterImageBuffer: webpBuf,
  });
  assert.equal(pdfWithWebp.subarray(0, 5).toString("ascii"), "%PDF-");
  assert.ok(pdfWithWebp.length > pdfBuffer.length, "嵌入 WebP 转码图后的 PDF 应包含图像数据");
});
