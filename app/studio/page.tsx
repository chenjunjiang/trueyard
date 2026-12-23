"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getTempRangeFForZone,
  lookupUsdaZoneByZip,
  type UsdaZone,
} from "@/lib/usda/filter";
import { trackFunnelEvent } from "@/lib/analytics";
import styles from "./studio.module.css";

type SpaceType = "backyard" | "front_yard" | "patio" | "garden";

interface StyleOption {
  slug: string;
  name: string;
  subtitle: string;
  previewSrc: string;
}

const SPACE_OPTIONS: Array<{ value: SpaceType; label: string }> = [
  { value: "backyard", label: "Backyard" },
  { value: "front_yard", label: "Front Yard" },
  { value: "patio", label: "Patio" },
  { value: "garden", label: "Garden" },
];

const STYLE_OPTIONS: StyleOption[] = [
  {
    slug: "native-cottage",
    name: "Native Cottage",
    subtitle: "Layered perennials",
    previewSrc: "/samples/sample-fence-after.jpg",
  },
  {
    slug: "modern-gravel",
    name: "Modern Gravel",
    subtitle: "Low-water hardscape",
    previewSrc: "/samples/sample-garden-after.jpg",
  },
  {
    slug: "clean-curb-appeal",
    name: "Clean Curb Appeal",
    subtitle: "Tidy lawn & beds",
    previewSrc: "/samples/sample-brick-after.jpg",
  },
  {
    slug: "drought-desert",
    name: "Drought Desert",
    subtitle: "Gravel & agave",
    previewSrc: "/samples/sample-garden-after.jpg",
  },
  {
    slug: "family-lawn",
    name: "Family Lawn",
    subtitle: "Open grass + borders",
    previewSrc: "/samples/sample-fence-after.jpg",
  },
  {
    slug: "shade-woodland",
    name: "Shade Woodland",
    subtitle: "Hostas & ferns",
    previewSrc: "/samples/sample-brick-after.jpg",
  },
  {
    slug: "farmhouse",
    name: "Modern Farmhouse",
    subtitle: "Clean borders & herbs",
    previewSrc: "/samples/sample-fence-after.jpg",
  },
  {
    slug: "mediterranean",
    name: "Mediterranean",
    subtitle: "Stone & olive tones",
    previewSrc: "/samples/sample-garden-after.jpg",
  },
  {
    slug: "japanese-zen",
    name: "Japanese Zen",
    subtitle: "Gravel & calm greenery",
    previewSrc: "/samples/sample-brick-after.jpg",
  },
  {
    slug: "coastal",
    name: "Coastal Breeze",
    subtitle: "Ornamental grasses",
    previewSrc: "/samples/sample-garden-after.jpg",
  },
  {
    slug: "pollinator-garden",
    name: "Pollinator Garden",
    subtitle: "Butterfly & bee blooms",
    previewSrc: "/samples/sample-fence-after.jpg",
  },
  {
    slug: "modern",
    name: "Contemporary Clean",
    subtitle: "Architectural beds",
    previewSrc: "/samples/sample-brick-after.jpg",
  },
];

const ALL_USDA_ZONES: UsdaZone[] = [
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
];

const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const PENDING_PHOTO_KEY = "trueyard_pending_photo";
const TURNSTILE_SITE_KEY = (
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || ""
).trim();
const TURNSTILE_SCRIPT_ID = "trueyard-cf-turnstile-script";

const VALID_SPACE_TYPES = new Set<SpaceType>(
  SPACE_OPTIONS.map((opt) => opt.value)
);
const VALID_STYLE_SLUGS = new Set<string>(
  STYLE_OPTIONS.map((opt) => opt.slug)
);
const VALID_USDA_ZONES = new Set<UsdaZone>(ALL_USDA_ZONES);

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: "light" | "dark" | "auto";
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    }
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

type WindowWithTurnstile = Window & { turnstile?: TurnstileApi };

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** 将上传文件或 DataURL 压缩为长边 <= 1600px 的 JPEG Blob（同时剥离 EXIF）。 */
async function compressImageSourceToJpegBlob(
  source: File | string
): Promise<Blob> {
  const isFile = typeof source !== "string";
  const srcUrl = isFile ? URL.createObjectURL(source) : source;

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode image."));
      el.src = srcUrl;
    });

    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas context unavailable.");
    }
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.86)
    );
    if (!blob) {
      throw new Error("Failed to compress photo.");
    }
    return blob;
  } finally {
    if (isFile) {
      URL.revokeObjectURL(srcUrl);
    }
  }
}

function StudioContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const planParam = searchParams.get("plan");
  const validPlan =
    planParam === "start_999" || planParam === "complete_1999"
      ? planParam
      : null;

  // 解析并校验 URL 预填参数（?zip= / ?zone= / ?space= / ?style=）
  const rawZipParam = (searchParams.get("zip") || "").trim();
  const rawZoneParam = (searchParams.get("zone") || "").trim().toLowerCase();
  const rawSpaceParam = (searchParams.get("space") || "").trim();
  const rawStyleParam = (searchParams.get("style") || "").trim();

  const manualZoneFromZip = rawZipParam.startsWith("manual:")
    ? rawZipParam.slice("manual:".length).toLowerCase()
    : "";
  const resolvedZoneParam = VALID_USDA_ZONES.has(rawZoneParam as UsdaZone)
    ? (rawZoneParam as UsdaZone)
    : VALID_USDA_ZONES.has(manualZoneFromZip as UsdaZone)
      ? (manualZoneFromZip as UsdaZone)
      : null;
  const initialZip = /^\d{5}$/.test(rawZipParam) ? rawZipParam : "78704";
  const initialUseManualZone = resolvedZoneParam !== null;
  const initialManualZone: UsdaZone = resolvedZoneParam ?? "8b";
  const initialSpaceType: SpaceType = VALID_SPACE_TYPES.has(
    rawSpaceParam as SpaceType
  )
    ? (rawSpaceParam as SpaceType)
    : "backyard";
  const initialStyleSlug = VALID_STYLE_SLUGS.has(rawStyleParam)
    ? rawStyleParam
    : "native-cottage";

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const otpInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const lastCompressedBlobRef = useRef<Blob | null>(null);
  const idempotencyKeyRef = useRef<string | null>(null);
  const turnstileContainerRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

  // 照片上传状态
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [fileMeta, setFileMeta] = useState<{ name: string; size: number } | null>(
    null
  );
  const [sourceKey, setSourceKey] = useState<string | null>(null);
  const [uploadToken, setUploadToken] = useState<string | null>(null);
  const [uploadState, setUploadState] = useState<
    "idle" | "uploading" | "ready" | "error"
  >("idle");
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // 邮编与 USDA Zone 状态
  const [zipCode, setZipCode] = useState<string>(initialZip);
  const [useManualZone, setUseManualZone] = useState<boolean>(
    initialUseManualZone
  );
  const [manualZone, setManualZone] = useState<UsdaZone>(initialManualZone);

  // 空间、风格与开关状态
  const [spaceType, setSpaceType] = useState<SpaceType>(initialSpaceType);
  const [styleSlug, setStyleSlug] = useState<string>(initialStyleSlug);
  const [lowMaintenance, setLowMaintenance] = useState<boolean>(true);
  const [diyBudget, setDiyBudget] = useState<boolean>(true);
  const [showcaseOptIn, setShowcaseOptIn] = useState<boolean>(false);

  // 邮箱、Turnstile 与 6 格 OTP 状态
  const [email, setEmail] = useState<string>("");
  const [turnstileToken, setTurnstileToken] = useState<string>("");
  const [otpDigits, setOtpDigits] = useState<string[]>([
    "",
    "",
    "",
    "",
    "",
    "",
  ]);
  const [otpSending, setOtpSending] = useState<boolean>(false);
  const [otpVerifying, setOtpVerifying] = useState<boolean>(false);
  const [otpSentMessage, setOtpSentMessage] = useState<string | null>(null);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState<number>(0);
  const [isEmailVerified, setIsEmailVerified] = useState<boolean>(false);
  const [freePreviewUsed, setFreePreviewUsed] = useState<boolean>(false);

  // 提交生成状态
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [needsUpgrade, setNeedsUpgrade] = useState<boolean>(false);

  // 即时 <10ms 客户端解析 5 位美国邮编 -> USDA Zone
  const zipMatch = useMemo(() => {
    const cleaned = zipCode.trim();
    if (cleaned.length !== 5) return null;
    return lookupUsdaZoneByZip(cleaned);
  }, [zipCode]);

  const zipNotFound = zipCode.trim().length === 5 && !zipMatch;

  // 重发倒计时
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  // 挂载时自动探测现有登录态 Session，已登录/付费用户无需重复收发 OTP
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/projects", {
      cache: "no-store",
      credentials: "include",
    })
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const data = (await res.json().catch(() => ({}))) as {
          email?: string;
        };
        if (!cancelled && typeof data.email === "string" && data.email.trim()) {
          setEmail(data.email.trim());
          setIsEmailVerified(true);
          setOtpSentMessage(null);
          setOtpError(null);
        }
      })
      .catch(() => {
        // 静默忽略，未登录用户正常走 OTP 验证
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 修改邮编/气候带/空间/风格等生成参数时重置幂等键
  useEffect(() => {
    idempotencyKeyRef.current = null;
  }, [
    zipCode,
    useManualZone,
    manualZone,
    spaceType,
    styleSlug,
    lowMaintenance,
    diyBudget,
  ]);

  // 按需动态加载并渲染 Cloudflare Turnstile 托管校验框
  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || isEmailVerified) {
      setTurnstileToken("");
      return;
    }

    let cancelled = false;
    const win = window as WindowWithTurnstile;

    const mountWidget = () => {
      if (cancelled || !turnstileContainerRef.current || !win.turnstile) return;
      if (turnstileWidgetIdRef.current) {
        try {
          win.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // 忽略已移除的 widget
        }
        turnstileWidgetIdRef.current = null;
      }
      turnstileWidgetIdRef.current = win.turnstile.render(
        turnstileContainerRef.current,
        {
          sitekey: TURNSTILE_SITE_KEY,
          theme: "light",
          callback: (token) => {
            if (!cancelled) setTurnstileToken(token);
          },
          "expired-callback": () => {
            if (!cancelled) setTurnstileToken("");
          },
          "error-callback": () => {
            if (!cancelled) setTurnstileToken("");
          },
        }
      );
    };

    if (win.turnstile) {
      mountWidget();
    } else {
      let script = document.getElementById(
        TURNSTILE_SCRIPT_ID
      ) as HTMLScriptElement | null;
      if (!script) {
        script = document.createElement("script");
        script.id = TURNSTILE_SCRIPT_ID;
        script.src =
          "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        script.defer = true;
        document.head.appendChild(script);
      }
      const handleLoad = () => mountWidget();
      script.addEventListener("load", handleLoad);
      return () => {
        cancelled = true;
        script?.removeEventListener("load", handleLoad);
        if (turnstileWidgetIdRef.current && win.turnstile) {
          try {
            win.turnstile.remove(turnstileWidgetIdRef.current);
          } catch {
            // 忽略
          }
          turnstileWidgetIdRef.current = null;
        }
      };
    }

    return () => {
      cancelled = true;
      if (turnstileWidgetIdRef.current && win.turnstile) {
        try {
          win.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // 忽略
        }
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [isEmailVerified]);

  /** 将已压缩的 JPEG Blob 直传至 R2。 */
  const uploadBlobToR2 = useCallback(async (blob: Blob) => {
    setUploadState("uploading");
    setUploadError(null);
    setSourceKey(null);
    setUploadToken(null);
    lastCompressedBlobRef.current = blob;

    try {
      const signRes = await fetch("/api/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contentType: "image/jpeg",
          fileSize: blob.size,
        }),
      });
      const signData = (await signRes.json().catch(() => ({}))) as {
        uploadUrl?: string;
        sourceKey?: string;
        uploadToken?: string;
        message?: string;
      };

      if (!signRes.ok || !signData.uploadUrl || !signData.sourceKey) {
        throw new Error(
          signData.message ||
            "Could not prepare secure photo upload. Please retry."
        );
      }

      const putRes = await fetch(signData.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "image/jpeg" },
        body: blob,
      });

      if (!putRes.ok) {
        throw new Error(
          "Photo upload failed due to a network error. Please retry."
        );
      }

      setSourceKey(signData.sourceKey);
      setUploadToken(signData.uploadToken ?? null);
      setUploadState("ready");
      // 更换新照片时重置幂等键
      idempotencyKeyRef.current = null;
      trackFunnelEvent("photo_uploaded", {
        file_size_kb: Math.round(blob.size / 1024),
        space_type: spaceType,
      });
    } catch (err) {
      setUploadState("error");
      setUploadError(
        err instanceof Error
          ? err.message
          : "Photo upload failed. Please retry."
      );
    }
  }, []);

  /** 处理用户选择的新照片：校验格式与 <=20MB -> 压缩长边 <=1600px -> R2 直传。 */
  const handleFileSelected = useCallback(
    async (file: File) => {
      setUploadError(null);
      setSubmitError(null);

      if (!ALLOWED_MIME_TYPES.has(file.type)) {
        setUploadState("error");
        setUploadError(
          "Unsupported file type. Please upload a JPG, PNG, or WebP photo."
        );
        return;
      }

      if (file.size > MAX_UPLOAD_BYTES) {
        const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
        setUploadState("error");
        setUploadError(
          `This photo is ${sizeMb} MB. Please upload a JPG, PNG, or WebP under 20 MB.`
        );
        return;
      }

      const localUrl = URL.createObjectURL(file);
      setPreviewUrl((prev) => {
        if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
        return localUrl;
      });
      setFileMeta({ name: file.name, size: file.size });

      try {
        const compressedBlob = await compressImageSourceToJpegBlob(file);
        await uploadBlobToR2(compressedBlob);
      } catch {
        setUploadState("error");
        setUploadError(
          "Could not process this image. Please try another JPG, PNG, or WebP photo."
        );
      }
    },
    [uploadBlobToR2]
  );

  // 从首页 sessionStorage 恢复待上传照片并自动开始直传
  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(PENDING_PHOTO_KEY);
      if (!raw) return;
      window.sessionStorage.removeItem(PENDING_PHOTO_KEY);
      const parsed = JSON.parse(raw) as {
        name?: string;
        size?: number;
        dataUrl?: string;
      };
      if (!parsed.dataUrl) return;

      setPreviewUrl(parsed.dataUrl);
      setFileMeta({
        name: parsed.name || "yard-photo.jpg",
        size: parsed.size || 0,
      });

      void compressImageSourceToJpegBlob(parsed.dataUrl)
        .then((blob) => uploadBlobToR2(blob))
        .catch(() => {
          setUploadState("error");
          setUploadError(
            "Could not process your photo from the previous step. Please select it again."
          );
        });
    } catch {
      // 忽略异常缓存
    }
  }, [uploadBlobToR2]);

  // 组件卸载时释放 blob URL
  useEffect(() => {
    return () => {
      if (previewUrl && previewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const handleRetryUpload = () => {
    if (lastCompressedBlobRef.current) {
      void uploadBlobToR2(lastCompressedBlobRef.current);
    } else {
      fileInputRef.current?.click();
    }
  };

  /** 发送 6 位邮箱验证码。 */
  const handleSendOtp = async () => {
    setOtpError(null);
    setOtpSentMessage(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes("@")) {
      setOtpError("Please enter a valid email address first.");
      return;
    }

    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setOtpError(
        "Please complete the security check below before requesting a code."
      );
      return;
    }

    setOtpSending(true);
    try {
      const res = await fetch("/api/otp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: trimmedEmail,
          ...(turnstileToken ? { turnstileToken } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
      };
      if (!res.ok || !data.ok) {
        setOtpError(
          data.message || "Could not send verification code. Please try again."
        );
        return;
      }

      setOtpSentMessage(
        "6-digit code sent! Check your inbox and paste it below."
      );
      setResendCooldown(60);
      setIsEmailVerified(false);
      setOtpDigits(["", "", "", "", "", ""]);
      otpInputRefs.current[0]?.focus();
    } catch {
      setOtpError("Network error while sending code. Please try again.");
    } finally {
      setOtpSending(false);
      if (TURNSTILE_SITE_KEY && turnstileWidgetIdRef.current) {
        const win = window as WindowWithTurnstile;
        try {
          win.turnstile?.reset(turnstileWidgetIdRef.current);
        } catch {
          // 忽略重置异常
        }
        setTurnstileToken("");
      }
    }
  };

  /** 校验 6 位邮箱 OTP 并获取登录态 Cookie。 */
  const verifyOtpCode = useCallback(
    async (code: string): Promise<boolean> => {
      const trimmedEmail = email.trim();
      if (!trimmedEmail || !/^\d{6}$/.test(code)) {
        return false;
      }

      setOtpVerifying(true);
      setOtpError(null);
      try {
        const res = await fetch("/api/otp/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: trimmedEmail, code }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          freePreviewUsed?: boolean;
          message?: string;
        };

        if (!res.ok || !data.ok) {
          setOtpError(
            data.message ||
              "That code is invalid or expired. Tap Send Code for a new one."
          );
          setIsEmailVerified(false);
          return false;
        }

        setIsEmailVerified(true);
        setFreePreviewUsed(Boolean(data.freePreviewUsed));
        setOtpSentMessage(null);
        return true;
      } catch {
        setOtpError("Network error while verifying code. Please try again.");
        return false;
      } finally {
        setOtpVerifying(false);
      }
    },
    [email]
  );

  const handleOtpChange = (index: number, rawValue: string) => {
    const digitsOnly = rawValue.replace(/\D/g, "");
    if (!digitsOnly) {
      const next = [...otpDigits];
      next[index] = "";
      setOtpDigits(next);
      return;
    }

    // 支持移动端自动填充或一次输入多位数字
    if (digitsOnly.length > 1) {
      const filled = digitsOnly.slice(0, 6).split("");
      const next = ["", "", "", "", "", ""];
      filled.forEach((ch, idx) => {
        next[idx] = ch;
      });
      setOtpDigits(next);
      const focusIdx = Math.min(filled.length, 5);
      otpInputRefs.current[focusIdx]?.focus();
      if (filled.length === 6) {
        void verifyOtpCode(next.join(""));
      }
      return;
    }

    const next = [...otpDigits];
    next[index] = digitsOnly;
    setOtpDigits(next);
    if (index < 5) {
      otpInputRefs.current[index + 1]?.focus();
    }
    const joined = next.join("");
    if (joined.length === 6) {
      void verifyOtpCode(joined);
    }
  };

  const handleOtpKeyDown = (
    index: number,
    e: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (e.key === "Backspace" && !otpDigits[index] && index > 0) {
      otpInputRefs.current[index - 1]?.focus();
    } else if (e.key === "ArrowLeft" && index > 0) {
      otpInputRefs.current[index - 1]?.focus();
    } else if (e.key === "ArrowRight" && index < 5) {
      otpInputRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData
      .getData("text")
      .replace(/\D/g, "")
      .slice(0, 6);
    if (pasted.length > 1) {
      e.preventDefault();
      const next = ["", "", "", "", "", ""];
      pasted.split("").forEach((ch, idx) => {
        next[idx] = ch;
      });
      setOtpDigits(next);
      otpInputRefs.current[Math.min(pasted.length, 5)]?.focus();
      if (pasted.length === 6) {
        void verifyOtpCode(pasted);
      }
    }
  };

  /** 提交生成任务 -> POST /api/renders -> 跳转 /result/<renderId>。 */
  const handleSubmit = async () => {
    if (isSubmitting) return;
    setSubmitError(null);
    setNeedsUpgrade(false);

    if (uploadState === "uploading") {
      setSubmitError("Your photo is still uploading. Please wait a second.");
      return;
    }
    if (!sourceKey) {
      setSubmitError("Please upload a yard photo first.");
      return;
    }

    const usingManual = useManualZone || zipNotFound;
    if (!usingManual && !zipMatch) {
      setSubmitError(
        "Please enter a valid 5-digit US ZIP code or pick your USDA Zone manually."
      );
      return;
    }

    // 若用户输入了 6 位码但尚未触发校验，提交前自动核销一次
    if (!isEmailVerified) {
      const code = otpDigits.join("");
      if (code.length === 6) {
        const ok = await verifyOtpCode(code);
        if (!ok) return;
      } else {
        setSubmitError(
          "Please verify your email with the 6-digit code so we can send your preview link."
        );
        return;
      }
    }

    setIsSubmitting(true);
    try {
      if (!idempotencyKeyRef.current) {
        idempotencyKeyRef.current =
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      }

      const res = await fetch("/api/renders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: idempotencyKeyRef.current,
          sourceKey,
          ...(uploadToken ? { uploadToken } : {}),
          zipCode: usingManual ? "" : zipMatch?.zip ?? "",
          manualZone: usingManual ? manualZone : null,
          spaceType,
          styleSlug,
          lowMaintenance,
          diyBudget,
          showcaseOptIn,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        renderId?: string;
        code?: string;
        message?: string;
      };

      if (!res.ok || !data.renderId) {
        // 非 2xx 失败时重置幂等键，防止重试命中旧失败记录
        idempotencyKeyRef.current = null;
        if (
          res.status === 402 ||
          data.code === "FREE_PREVIEW_USED" ||
          data.code === "INSUFFICIENT_CREDITS"
        ) {
          setNeedsUpgrade(true);
        }
        setSubmitError(
          data.message ||
            "Could not start your redesign right now. Please try again."
        );
        setIsSubmitting(false);
        return;
      }

      const nextUrl = validPlan
        ? `/result/${data.renderId}?plan=${encodeURIComponent(validPlan)}`
        : `/result/${data.renderId}`;
      router.push(nextUrl);
    } catch {
      idempotencyKeyRef.current = null;
      setSubmitError(
        "Network error while starting your redesign. Please try again."
      );
      setIsSubmitting(false);
    }
  };

  const ctaLabel = isSubmitting
    ? "Starting Your Redesign..."
    : uploadState === "uploading"
      ? "Uploading Photo..."
      : "Generate My Free Preview";

  return (
    <>
      <header className={styles.siteHeader}>
        <div className={`${styles.container} ${styles.headerInner}`}>
          <Link className={styles.brand} href="/">
            <span className={styles.brandMark} aria-hidden="true" />
            TrueYard
          </Link>
          <div className={styles.headerRight}>
            {validPlan ? (
              <span className={styles.planPill}>
                {validPlan === "complete_1999"
                  ? "Selected: Complete Yard Plan ($19.99)"
                  : "Selected: Start Pack ($9.99)"}
              </span>
            ) : null}
            <span className={styles.stepPill}>Step 2 of 2 · Yard Details</span>
          </div>
        </div>
      </header>

      <main className={`${styles.container} ${styles.studioGrid}`}>
        {/* Left Sticky Photo Preview */}
        <aside className={styles.photoPanel}>
          <div className={`${styles.photoFrame} ph-no-capture`}>
            {previewUrl ? (
              <>
                <img
                  className="ph-no-capture"
                  src={previewUrl}
                  alt="Uploaded homeowner yard photo"
                />
                <span className={styles.lockBadge}>
                  <svg
                    className={styles.iconSm}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 3 4 6v6c0 5 3.5 8.5 8 9.5 4.5-1 8-4.5 8-9.5V6l-8-3Z" />
                    <path d="m9 12 2 2 4-4" />
                  </svg>
                  House &amp; fence kept intact
                </span>
                {uploadState === "uploading" ? (
                  <span className={styles.uploadStatusOverlay}>
                    Uploading...
                  </span>
                ) : null}
                {uploadState === "ready" ? (
                  <span
                    className={`${styles.uploadStatusOverlay} ${styles.uploadStatusReady}`}
                  >
                    Ready
                  </span>
                ) : null}
              </>
            ) : (
              <label
                className={`${styles.emptyPhotoDrop} ${
                  isDragging ? styles.emptyPhotoDropDragging : ""
                }`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) void handleFileSelected(file);
                }}
              >
                <span className={styles.emptyPhotoIcon} aria-hidden="true">
                  <svg
                    className={styles.iconMd}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M14.5 4h-5L7.5 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3.5l-2-3Z" />
                    <circle cx="12" cy="13" r="3.5" />
                  </svg>
                </span>
                <span className={styles.emptyPhotoTitle}>
                  Tap or drop 1 yard photo
                </span>
                <span className={styles.emptyPhotoHint}>
                  JPG, PNG, WebP · up to 20 MB
                </span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleFileSelected(file);
                  }}
                />
              </label>
            )}
          </div>

          <div className={styles.photoMeta}>
            <span className={styles.photoFileName}>
              {fileMeta
                ? `${fileMeta.name}${
                    fileMeta.size > 0
                      ? ` · ${formatFileSize(fileMeta.size)}`
                      : ""
                  }`
                : "No photo uploaded yet"}
            </span>
            <button
              className={styles.replaceBtn}
              type="button"
              onClick={() => fileInputRef.current?.click()}
            >
              {previewUrl ? "Change Photo" : "Upload Photo"}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleFileSelected(file);
                e.target.value = "";
              }}
            />
          </div>

          {uploadError ? (
            <div className={styles.errorBanner} role="alert">
              <span>{uploadError}</span>
              <button
                className={styles.retryBtn}
                type="button"
                onClick={handleRetryUpload}
              >
                Retry Upload
              </button>
            </div>
          ) : null}
        </aside>

        {/* Right Form Panel */}
        <section className={styles.formPanel}>
          <h1>Set Your Yard Details</h1>
          <p className={styles.formSub}>
            Enter your 5-digit US ZIP code and pick a look — we&apos;ll match
            real plants for your climate and keep your house and fence
            unchanged.
          </p>

          {/* 1. US ZIP Code & Instant USDA Zone */}
          <div className={styles.block}>
            <div className={styles.blockTitle}>
              1. US ZIP Code <span>Matches local USDA plants</span>
            </div>
            <div className={styles.zipRow}>
              <input
                className={styles.zipInput}
                type="text"
                value={zipCode}
                maxLength={5}
                inputMode="numeric"
                placeholder="e.g. 78704"
                aria-label="5-digit US ZIP code"
                onChange={(e) => {
                  const digits = e.target.value.replace(/\D/g, "").slice(0, 5);
                  setZipCode(digits);
                  if (digits.length === 5 && lookupUsdaZoneByZip(digits)) {
                    setUseManualZone(false);
                  }
                }}
              />

              {!useManualZone && zipMatch ? (
                <span className={styles.zoneDetected} aria-live="polite">
                  <svg
                    className={styles.iconSm}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 21s-6-5.6-6-10a6 6 0 1 1 12 0c0 4.4-6 10-6 10Z" />
                    <circle cx="12" cy="11" r="2" />
                  </svg>
                  USDA Zone {zipMatch.zone} · {zipMatch.tempRangeF}
                </span>
              ) : null}

              {!useManualZone && zipNotFound ? (
                <span className={styles.zoneWarn} role="status">
                  ZIP not found — pick your USDA Zone below
                </span>
              ) : null}

              {useManualZone ? (
                <span className={styles.zoneDetected} aria-live="polite">
                  <svg
                    className={styles.iconSm}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 21s-6-5.6-6-10a6 6 0 1 1 12 0c0 4.4-6 10-6 10Z" />
                    <circle cx="12" cy="11" r="2" />
                  </svg>
                  USDA Zone {manualZone} · {getTempRangeFForZone(manualZone)}
                </span>
              ) : null}
            </div>

            <div className={styles.manualZone}>
              Not in the US?{" "}
              <button
                className={styles.manualZoneLink}
                type="button"
                onClick={() => setUseManualZone((prev) => !prev)}
              >
                {useManualZone
                  ? "Use 5-digit US ZIP instead"
                  : "Pick USDA Zone manually (3a–11b)"}
              </button>
            </div>

            {useManualZone || zipNotFound ? (
              <div className={styles.manualSelectRow}>
                <label className={styles.hintSmall} htmlFor="manual-zone-select">
                  Select USDA Hardiness Zone:
                </label>
                <select
                  id="manual-zone-select"
                  className={styles.zoneSelect}
                  value={manualZone}
                  onChange={(e) => {
                    setManualZone(e.target.value as UsdaZone);
                    setUseManualZone(true);
                  }}
                >
                  {ALL_USDA_ZONES.map((z) => (
                    <option key={z} value={z}>
                      Zone {z} ({getTempRangeFForZone(z)})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>

          {/* 2. Space & 12 Visual Styles */}
          <div className={styles.block}>
            <div className={styles.blockTitle}>
              2. Space &amp; Style <span>Swipe to pick from 12 looks</span>
            </div>
            <div className={styles.chipGroup} role="radiogroup" aria-label="Space type">
              {SPACE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={spaceType === opt.value}
                  className={`${styles.chip} ${
                    spaceType === opt.value ? styles.chipActive : ""
                  }`}
                  onClick={() => setSpaceType(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div
              className={styles.styleRail}
              role="radiogroup"
              aria-label="Choose landscape style"
            >
              {STYLE_OPTIONS.map((style) => (
                <button
                  key={style.slug}
                  type="button"
                  role="radio"
                  aria-checked={styleSlug === style.slug}
                  className={`${styles.styleCard} ${
                    styleSlug === style.slug ? styles.styleCardActive : ""
                  }`}
                  onClick={() => setStyleSlug(style.slug)}
                >
                  <img src={style.previewSrc} alt={style.name} loading="lazy" />
                  <div className={styles.styleCardBody}>
                    <strong>{style.name}</strong>
                    <span>{style.subtitle}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* 3. Practical Scope */}
          <div className={styles.block}>
            <div className={styles.blockTitle}>3. Practical Scope</div>
            <label className={styles.toggleRow}>
              <div>
                <strong>Low-Maintenance Hardscape</strong>
                <small>
                  Favor gravel, stone paths, and hardy shrubs over thirsty grass
                </small>
              </div>
              <input
                className={styles.switchInput}
                type="checkbox"
                checked={lowMaintenance}
                onChange={(e) => setLowMaintenance(e.target.checked)}
                aria-label="Low-Maintenance Hardscape"
              />
            </label>
            <label className={styles.toggleRow}>
              <div>
                <strong>Budget-Friendly DIY Scope</strong>
                <small>
                  Realistic homeowner ideas — no luxury pools or $100k rebuilds
                </small>
              </div>
              <input
                className={styles.switchInput}
                type="checkbox"
                checked={diyBudget}
                onChange={(e) => setDiyBudget(e.target.checked)}
                aria-label="Budget-Friendly DIY Scope"
              />
            </label>
          </div>

          {/* 4. Email Delivery & 6-Box Auto-Advance OTP */}
          <div className={styles.block}>
            <div className={styles.blockTitle}>
              4. Where should we send your free preview?{" "}
              <span>No password needed</span>
            </div>
            <div className={styles.emailGrid}>
              <input
                className={styles.textInput}
                type="email"
                value={email}
                placeholder="you@example.com"
                aria-label="Email address"
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (isEmailVerified) {
                    setIsEmailVerified(false);
                  }
                }}
              />
              <button
                className={styles.sendCodeBtn}
                type="button"
                disabled={otpSending || resendCooldown > 0}
                onClick={handleSendOtp}
              >
                {otpSending
                  ? "Sending..."
                  : resendCooldown > 0
                    ? `Resend (${resendCooldown}s)`
                    : "Send Code"}
              </button>
            </div>

            {otpSentMessage ? (
              <div className={styles.otpFeedback} role="status">
                {otpSentMessage}
              </div>
            ) : null}

            {isEmailVerified ? (
              <div className={styles.verifiedPill} role="status">
                <svg
                  className={styles.iconSm}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="9" />
                  <path d="m8.5 12.5 2.5 2.5 4.5-5" />
                </svg>
                {email
                  ? `Signed in as ${email} · Ready to generate`
                  : "Email verified · Ready to generate"}
                {freePreviewUsed
                  ? " (Paid pack required if free preview was already used)"
                  : ""}
              </div>
            ) : (
              <>
                {TURNSTILE_SITE_KEY ? (
                  <div
                    ref={turnstileContainerRef}
                    style={{ marginTop: "var(--space-3)" }}
                  />
                ) : null}
                <div className={styles.otpRow}>
                  <div className={styles.otpBoxes} aria-label="6-digit code">
                    {otpDigits.map((digit, index) => (
                      <input
                        key={index}
                        ref={(el) => {
                          otpInputRefs.current[index] = el;
                        }}
                        className={styles.otpBox}
                        type="text"
                        maxLength={6}
                        inputMode="numeric"
                        autoComplete={index === 0 ? "one-time-code" : "off"}
                        aria-label={`Verification digit ${index + 1}`}
                        value={digit}
                        disabled={otpVerifying}
                        onChange={(e) => handleOtpChange(index, e.target.value)}
                        onKeyDown={(e) => handleOtpKeyDown(index, e)}
                        onPaste={handleOtpPaste}
                      />
                    ))}
                  </div>
                  <span className={styles.hintSmall}>
                    {otpVerifying
                      ? "Verifying code..."
                      : "Paste 6-digit code — we'll also email your preview link when ready."}
                  </span>
                </div>
              </>
            )}

            {otpError ? (
              <div className={styles.otpError} role="alert">
                {otpError}
              </div>
            ) : null}

            <label className={styles.optinLabel}>
              <input
                type="checkbox"
                checked={showcaseOptIn}
                onChange={(e) => setShowcaseOptIn(e.target.checked)}
              />
              <span>
                Optional: Allow TrueYard to feature my anonymized before/after
                on the homepage (unchecked by default).
              </span>
            </label>
          </div>

          {submitError ? (
            <div className={styles.submitErrorBox} role="alert">
              <span>{submitError}</span>
              {needsUpgrade ? (
                <Link className={styles.upgradeLink} href="/pricing">
                  View One-Time Packs ($9.99 / $19.99)
                </Link>
              ) : null}
            </div>
          ) : null}

          <div className={styles.submitBar}>
            <button
              className={styles.primaryBtn}
              type="button"
              disabled={isSubmitting || uploadState === "uploading"}
              onClick={handleSubmit}
            >
              {ctaLabel}
              <svg
                className={styles.iconSm}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M5 12h14" />
                <path d="m13 6 6 6-6 6" />
              </svg>
            </button>
            <div className={styles.submitNote}>
              Takes ~25 seconds · Photo auto-deletes in 7 days (free) · Never
              trains AI
            </div>
          </div>
        </section>
      </main>

      {/* Mobile Sticky Bottom CTA */}
      <div className={styles.mobileStickyCta}>
        <button
          className={styles.primaryBtn}
          type="button"
          disabled={isSubmitting || uploadState === "uploading"}
          onClick={handleSubmit}
        >
          {ctaLabel}
          <svg
            className={styles.iconSm}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M5 12h14" />
            <path d="m13 6 6 6-6 6" />
          </svg>
        </button>
        <div className={styles.submitNote}>
          1st preview free · ~25 sec · Never trains AI
        </div>
      </div>
    </>
  );
}

export default function StudioPage() {
  return (
    <Suspense fallback={null}>
      <StudioContent />
    </Suspense>
  );
}
