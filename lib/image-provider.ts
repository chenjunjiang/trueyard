import type { SpaceType } from "./db.ts";

/** 统一生图请求入参（所有图片均须先经 stripExifMetadata 剥离 EXIF 后传入）。 */
export interface RedesignInput {
  imageBuffer: Buffer;
  usdaZone: string;
  spaceType: SpaceType;
  styleSlug: string;
  lowMaintenance: boolean;
  diyBudget: boolean;
  /** 可选偏移重跑序号，微调种植构图但保持所有建筑硬结构不动。 */
  variationSeed?: number;
}

/** 统一生图响应结果。 */
export interface RedesignResult {
  imageBuffer: Buffer;
  provider: string;
  model: string;
  costMicros: number;
}

/**
 * 极简可插拔生图供应商接口（ADR-001）：
 * 仅保留 1 个方法，支持主 BytePlus Seedream 5.5 与热备 Gemini 3.1 Flash Image 无缝切换。
 */
export interface ImageProvider {
  generateRedesign(input: RedesignInput): Promise<RedesignResult>;
}

const DEFAULT_TIMEOUT_MS = 75_000;
const DEFAULT_BYTEPLUS_BASE_URL = "https://ark.ap-southeast.bytepluses.com/api/v3";
const DEFAULT_BYTEPLUS_MODEL = "seedream-5-5-preview";
const DEFAULT_BYTEPLUS_COST_MICROS = 30_000; // 约 $0.03 / 张
const DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-image";
const DEFAULT_GEMINI_COST_MICROS = 101_000; // 约 $0.101 / 张

const SPACE_LABELS: Record<SpaceType, string> = {
  backyard: "backyard",
  front_yard: "front yard",
  patio: "patio and surrounding planting beds",
  garden: "residential garden",
};

/**
 * 构造严格保结构景观改造提示词：
 * 显式锁定房屋主体、门窗、木栅栏、gates 与 driveways 保持原位不变，
 * 仅在地面与种植区进行符合 USDA 气候带的真实景观改造。
 */
export function buildStructurePreservingPrompt(input: RedesignInput): string {
  const spaceLabel = SPACE_LABELS[input.spaceType] || "yard";
  const styleLabel = input.styleSlug.replace(/[-_]+/g, " ").trim();
  const careClause = input.lowMaintenance
    ? "Use drought-tolerant, low-maintenance perennials, native ornamental grasses, and clean mulch or gravel borders."
    : "Use lush layered perennials, flowering shrubs, and balanced seasonal foliage.";
  const budgetClause = input.diyBudget
    ? "Keep hardscaping DIY-friendly and realistic in cost: simple stepping stones, natural edging, decomposed granite, and accessible nursery plants."
    : "Include refined residential hardscaping, stone edging, and cohesive outdoor living accents.";
  const variationClause =
    typeof input.variationSeed === "number"
      ? ` Provide a fresh planting composition variation #${input.variationSeed} while keeping every structural anchor identical.`
      : "";

  return [
    `Photorealistic residential landscape redesign of this ${spaceLabel} in a ${styleLabel} style suited for USDA Hardiness Zone ${input.usdaZone}.`,
    "STRICT STRUCTURAL LOCK: Preserve the exact house structure, roofline, siding, brick, stucco, windows, doors, porches, stairs, wooden fences, gates, and driveways in their exact original position, shape, material, and perspective.",
    "Do not move, remove, resize, or distort the house, windows, doors, wooden fences, gates, or driveways. Keep the exact camera angle and natural daylight direction.",
    "Only redesign the ground plane, lawn areas, soil beds, and planting borders with botanically realistic plants that thrive in USDA Zone " +
      `${input.usdaZone}.`,
    careClause,
    budgetClause,
    variationClause,
    "Output a natural, unedited architectural daylight photograph with realistic shadows and no text, labels, or watermarks.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** 自定义上游供应商错误，携带脱敏错误码用于重试与退额判断。 */
export class ImageProviderError extends Error {
  readonly code: "UPSTREAM_TIMEOUT" | "UPSTREAM_PROVIDER_ERROR";
  readonly provider: string;

  constructor(
    code: "UPSTREAM_TIMEOUT" | "UPSTREAM_PROVIDER_ERROR",
    provider: string,
    message: string
  ) {
    super(message);
    this.name = "ImageProviderError";
    this.code = code;
    this.provider = provider;
  }
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === "TimeoutError" ||
    err.name === "AbortError" ||
    /timeout|timed out|aborted/i.test(err.message)
  );
}

export interface BytePlusProviderOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  costMicros?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * 主通道：BytePlus ModelArk 海外节点（Seedream 5.5）。
 */
export class BytePlusSeedreamProvider implements ImageProvider {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly costMicros: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: BytePlusProviderOptions = {}) {
    this.apiKey = (options.apiKey ?? process.env.BYTEPLUS_API_KEY ?? "").trim();
    this.baseUrl = (options.baseUrl ?? process.env.BYTEPLUS_BASE_URL ?? DEFAULT_BYTEPLUS_BASE_URL)
      .trim()
      .replace(/\/+$/, "");
    this.model = (options.model ?? process.env.BYTEPLUS_MODEL ?? DEFAULT_BYTEPLUS_MODEL).trim();
    this.costMicros =
      options.costMicros ??
      (Number(process.env.BYTEPLUS_COST_MICROS) || DEFAULT_BYTEPLUS_COST_MICROS);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async generateRedesign(input: RedesignInput): Promise<RedesignResult> {
    if (!this.apiKey) {
      throw new ImageProviderError(
        "UPSTREAM_PROVIDER_ERROR",
        "byteplus",
        "BYTEPLUS_API_KEY is not configured"
      );
    }

    const prompt = buildStructurePreservingPrompt(input);
    const dataUrl = `data:image/jpeg;base64,${input.imageBuffer.toString("base64")}`;

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/images/generations`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          prompt,
          image: dataUrl,
          size: "2K",
          response_format: "b64_json",
          watermark: false,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      console.error(
        "[image-provider][byteplus] request error:",
        err instanceof Error ? `${err.name}: ${err.message}` : String(err)
      );
      if (isAbortOrTimeoutError(err)) {
        throw new ImageProviderError("UPSTREAM_TIMEOUT", "byteplus", "BytePlus request timed out");
      }
      throw new ImageProviderError("UPSTREAM_PROVIDER_ERROR", "byteplus", "BytePlus network failure");
    }

    if (!response.ok) {
      const errSnippet = (await response.text().catch(() => "")).slice(0, 240);
      console.error("[image-provider][byteplus] non-ok HTTP", response.status, errSnippet);
      throw new ImageProviderError(
        "UPSTREAM_PROVIDER_ERROR",
        "byteplus",
        `BytePlus HTTP ${response.status}`
      );
    }

    const payload = (await response.json()) as {
      data?: Array<{ b64_json?: string; url?: string }>;
    };
    const first = payload.data?.[0];
    if (first?.b64_json) {
      return {
        imageBuffer: Buffer.from(first.b64_json, "base64"),
        provider: "byteplus",
        model: this.model,
        costMicros: this.costMicros,
      };
    }
    if (first?.url) {
      try {
        const imgRes = await this.fetchImpl(first.url, {
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!imgRes.ok) {
          throw new Error(`HTTP ${imgRes.status}`);
        }
        const arrayBuf = await imgRes.arrayBuffer();
        return {
          imageBuffer: Buffer.from(arrayBuf),
          provider: "byteplus",
          model: this.model,
          costMicros: this.costMicros,
        };
      } catch (err) {
        if (isAbortOrTimeoutError(err)) {
          throw new ImageProviderError(
            "UPSTREAM_TIMEOUT",
            "byteplus",
            "BytePlus image download timed out"
          );
        }
        throw new ImageProviderError(
          "UPSTREAM_PROVIDER_ERROR",
          "byteplus",
          "BytePlus image download failed"
        );
      }
    }

    throw new ImageProviderError(
      "UPSTREAM_PROVIDER_ERROR",
      "byteplus",
      "BytePlus returned empty image payload"
    );
  }
}

export interface GeminiProviderOptions {
  apiKey?: string;
  model?: string;
  costMicros?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * 热备通道：Google Gemini Paid Tier（gemini-3.1-flash-image）。
 */
export class GeminiImageProvider implements ImageProvider {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly costMicros: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GeminiProviderOptions = {}) {
    this.apiKey = (options.apiKey ?? process.env.GEMINI_API_KEY ?? "").trim();
    this.model = (options.model ?? process.env.GEMINI_IMAGE_MODEL ?? DEFAULT_GEMINI_MODEL).trim();
    this.costMicros =
      options.costMicros ??
      (Number(process.env.GEMINI_COST_MICROS) || DEFAULT_GEMINI_COST_MICROS);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async generateRedesign(input: RedesignInput): Promise<RedesignResult> {
    if (!this.apiKey) {
      throw new ImageProviderError(
        "UPSTREAM_PROVIDER_ERROR",
        "gemini",
        "GEMINI_API_KEY is not configured"
      );
    }

    const prompt = buildStructurePreservingPrompt(input);
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.model
    )}:generateContent`;

    let response: Response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                {
                  inlineData: {
                    mimeType: "image/jpeg",
                    data: input.imageBuffer.toString("base64"),
                  },
                },
              ],
            },
          ],
          generationConfig: {
            responseModalities: ["IMAGE"],
          },
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      if (isAbortOrTimeoutError(err)) {
        throw new ImageProviderError("UPSTREAM_TIMEOUT", "gemini", "Gemini request timed out");
      }
      throw new ImageProviderError("UPSTREAM_PROVIDER_ERROR", "gemini", "Gemini network failure");
    }

    if (!response.ok) {
      throw new ImageProviderError(
        "UPSTREAM_PROVIDER_ERROR",
        "gemini",
        `Gemini HTTP ${response.status}`
      );
    }

    const payload = (await response.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            inlineData?: { data?: string; mimeType?: string };
          }>;
        };
      }>;
    };

    const parts = payload.candidates?.[0]?.content?.parts ?? [];
    const imagePart = parts.find((p) => Boolean(p.inlineData?.data));
    if (!imagePart?.inlineData?.data) {
      throw new ImageProviderError(
        "UPSTREAM_PROVIDER_ERROR",
        "gemini",
        "Gemini returned empty image payload"
      );
    }

    return {
      imageBuffer: Buffer.from(imagePart.inlineData.data, "base64"),
      provider: "gemini",
      model: this.model,
      costMicros: this.costMicros,
    };
  }
}

/**
 * 主备自动降级包装器：
 * 主通道失败或超时时自动降级到热备通道，对外仍保持极简 ImageProvider 单方法契约。
 */
export class FallbackImageProvider implements ImageProvider {
  private readonly primary: ImageProvider;
  private readonly fallback: ImageProvider | null;

  constructor(primary: ImageProvider, fallback: ImageProvider | null = null) {
    this.primary = primary;
    this.fallback = fallback;
  }

  async generateRedesign(input: RedesignInput): Promise<RedesignResult> {
    try {
      return await this.primary.generateRedesign(input);
    } catch (primaryErr) {
      if (!this.fallback) {
        throw primaryErr;
      }
      return await this.fallback.generateRedesign(input);
    }
  }
}

/**
 * 工厂函数：按环境变量 IMAGE_PROVIDER 组装默认双通道 ImageProvider（默认主 BytePlus、备 Gemini）。
 */
export function createImageProvider(options?: {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): ImageProvider {
  const preferred = (process.env.IMAGE_PROVIDER || "byteplus").trim().toLowerCase();
  const hasBytePlus = Boolean(process.env.BYTEPLUS_API_KEY?.trim());
  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());

  const byteplus = new BytePlusSeedreamProvider({
    timeoutMs: options?.timeoutMs,
    fetchImpl: options?.fetchImpl,
  });
  const gemini = new GeminiImageProvider({
    timeoutMs: options?.timeoutMs,
    fetchImpl: options?.fetchImpl,
  });

  if (preferred === "gemini") {
    return new FallbackImageProvider(gemini, hasBytePlus ? byteplus : null);
  }
  return new FallbackImageProvider(byteplus, hasGemini ? gemini : null);
}
