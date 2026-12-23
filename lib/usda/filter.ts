import zipZonesData from "./zip-zones.json" with { type: "json" };
import plantsData from "./plants.json" with { type: "json" };

export type UsdaZone =
  | "3a"
  | "3b"
  | "4a"
  | "4b"
  | "5a"
  | "5b"
  | "6a"
  | "6b"
  | "7a"
  | "7b"
  | "8a"
  | "8b"
  | "9a"
  | "9b"
  | "10a"
  | "10b"
  | "11a"
  | "11b";

export interface PlantItem {
  id: string;
  commonName: string;
  scientificName: string;
  minZone: number;
  maxZone: number;
  sun: "full_sun" | "part_shade" | "shade";
  droughtTolerant: boolean;
  lowMaintenance: boolean;
  matureHeightFt: string;
  matureSpreadFt: string;
  spaces: Array<"backyard" | "front_yard" | "patio" | "garden">;
  styles: string[];
  note: string;
}

interface ZipZonesDataset {
  version: string;
  tempRangesF: Record<UsdaZone, string>;
  exact: Record<string, UsdaZone>;
  prefixes: Record<string, UsdaZone>;
}

const VALID_USDA_ZONES: ReadonlySet<string> = new Set<UsdaZone>([
  "3a",
  "3b",
  "4a",
  "4b",
  "5a",
  "5b",
  "6a",
  "6b",
  "7a",
  "7b",
  "8a",
  "8b",
  "9a",
  "9b",
  "10a",
  "10b",
  "11a",
  "11b",
]);

const ZIP_RE = /^\d{5}$/;

const dataset = zipZonesData as ZipZonesDataset;
const allPlants = plantsData as PlantItem[];

/** 将标准 USDA 气候带字符串转换为可比较的数值（如 4a -> 4.0，4b -> 4.5，8b -> 8.5）。 */
export function zoneToNumber(zone: UsdaZone): number {
  const num = Number.parseInt(zone.slice(0, -1), 10);
  const sub = zone.slice(-1);
  return sub === "b" ? num + 0.5 : num;
}

/** 校验字符串是否为受支持的 USDA 气候带（3a–11b）。 */
export function isValidUsdaZone(zone: string): zone is UsdaZone {
  return VALID_USDA_ZONES.has(zone);
}

/** 获取指定 USDA 气候带对应的冬季极端低温区间（华氏度）。 */
export function getTempRangeFForZone(zone: UsdaZone): string {
  return dataset.tempRangesF[zone];
}

/**
 * 按 5 位美国邮编查询 USDA Hardiness Zone（2023 版）：
 * 优先命中高精度 5 位 exact 表，未命中时回退至全美 3 位邮编前缀映射；
 * 非法格式或未分配的邮编返回 null。
 */
export function lookupUsdaZoneByZip(
  zipCode: string
): { zip: string; zone: UsdaZone; tempRangeF: string } | null {
  if (typeof zipCode !== "string") return null;
  const normalized = zipCode.trim();
  if (!ZIP_RE.test(normalized)) return null;

  const exactZone = dataset.exact[normalized];
  const zone = exactZone ?? dataset.prefixes[normalized.slice(0, 3)];
  if (!zone || !isValidUsdaZone(zone)) return null;

  return {
    zip: normalized,
    zone,
    tempRangeF: dataset.tempRangesF[zone],
  };
}

/**
 * 代码级 USDA 气候带植物筛选：
 * 1. 严格执行 minZone <= zoneNum <= maxZone 气候带红线，绝不放宽；
 * 2. 结合空间类型、设计风格与低维护偏好打分排序，输出最适配的本地植物清单（默认 6 种）。
 */
export function filterPlantsForZone(params: {
  usdaZone: string;
  spaceType?: string;
  styleSlug?: string;
  lowMaintenance?: boolean;
  limit?: number;
}): PlantItem[] {
  const rawZone = typeof params.usdaZone === "string" ? params.usdaZone.trim().toLowerCase() : "";
  if (!isValidUsdaZone(rawZone)) {
    return [];
  }

  const limit = params.limit === undefined ? 6 : Math.max(0, Math.floor(params.limit));
  if (limit === 0) {
    return [];
  }

  const zoneNum = zoneToNumber(rawZone);
  const normalizedSpace = params.spaceType?.trim().toLowerCase();
  const normalizedStyle = params.styleSlug?.trim().toLowerCase();
  const preferLowMaintenance = params.lowMaintenance === true;

  // 第一道硬门禁：严格按 USDA 气候带耐寒区间过滤
  const hardyPlants = allPlants.filter(
    (plant) => plant.minZone <= zoneNum && zoneNum <= plant.maxZone
  );

  // 按空间、风格、低维护开关和耐寒中心匹配度打分排序
  const scored = hardyPlants.map((plant) => {
    let score = 0;

    if (normalizedSpace && plant.spaces.includes(normalizedSpace as PlantItem["spaces"][number])) {
      score += 40;
    }

    if (normalizedStyle) {
      if (plant.styles.includes(normalizedStyle)) {
        score += 35;
      } else if (
        normalizedStyle.includes("desert") &&
        plant.styles.includes("drought-desert")
      ) {
        score += 25;
      } else if (
        normalizedStyle.includes("gravel") &&
        plant.styles.includes("modern-gravel")
      ) {
        score += 25;
      } else if (
        normalizedStyle.includes("cottage") &&
        plant.styles.includes("native-cottage")
      ) {
        score += 25;
      } else if (
        normalizedStyle.includes("shade") &&
        plant.styles.includes("shade-woodland")
      ) {
        score += 25;
      }
    }

    if (preferLowMaintenance) {
      if (plant.lowMaintenance) score += 20;
      if (plant.droughtTolerant) score += 6;
    }

    // 气候带中心舒适度微调（越贴近植物耐寒中位数分越高）
    const midpoint = (plant.minZone + plant.maxZone) / 2;
    const distancePenalty = Math.abs(zoneNum - midpoint);
    score += Math.max(0, 10 - distancePenalty);

    return { plant, score };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.plant.id.localeCompare(b.plant.id);
  });

  return scored.slice(0, limit).map((item) => item.plant);
}
