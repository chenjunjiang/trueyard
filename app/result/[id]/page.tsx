"use client";

import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { BeforeAfterSlider } from "@/components/BeforeAfterSlider";
import { trackFunnelEvent } from "@/lib/analytics";
import styles from "./result.module.css";

interface PlantItemDto {
  id: string;
  commonName: string;
  scientificName: string;
  sun: "full_sun" | "part_shade" | "shade";
  droughtTolerant: boolean;
  lowMaintenance: boolean;
  matureHeightFt: string;
  matureSpreadFt: string;
  note?: string;
}

interface RenderResponseDto {
  renderId: string;
  status: "queued" | "processing" | "succeeded" | "failed";
  usdaZone: string;
  zipCode: string;
  spaceType: string;
  styleSlug: string;
  lowMaintenance: boolean;
  diyBudget: boolean;
  isUnlocked: boolean;
  freeRerenderUsed: boolean;
  errorCode: string | null;
  beforeUrl: string | null;
  afterUrl: string | null;
  hdDownloadUrl: string | null;
  plants: PlantItemDto[];
  plantsTotal: number;
  createdAt: string;
  expiresAt: string;
}

interface Compare4Card {
  renderId: string;
  styleSlug: string;
  status: "queued" | "processing" | "succeeded" | "failed";
  afterUrl?: string | null;
  hdDownloadUrl?: string | null;
}

type PlanCode = "complete_1999" | "start_999";

const POLL_BACKOFF_MS = [3000, 5000, 8000];
const CHECKOUT_UNLOCK_POLL_MS = 2000;
const CHECKOUT_UNLOCK_MAX_ATTEMPTS = 15;

const DEFAULT_SAMPLE_BOARD = [
  { label: "Native Cottage", src: "/samples/sample-fence-after.jpg" },
  { label: "Modern Gravel", src: "/samples/sample-garden-after.jpg" },
  { label: "Classic Border", src: "/samples/sample-brick-after.jpg" },
  { label: "Drought-Tolerant", src: "/samples/sample-fence-after.jpg" },
];

function formatTitleCase(value: string): string {
  return value
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatSun(sun: PlantItemDto["sun"]): string {
  if (sun === "full_sun") return "Full Sun";
  if (sun === "part_shade") return "Part Shade";
  return "Shade";
}

function formatCareSummary(plant: PlantItemDto): string {
  if (plant.droughtTolerant) return "Drought Tolerant";
  if (plant.lowMaintenance) return "Low Maintenance";
  return "Zone-Adapted";
}

function isManualZip(zipCode: string): boolean {
  return zipCode.startsWith("manual:");
}

function formatLocationLabel(zipCode: string, usdaZone: string): string {
  return isManualZip(zipCode)
    ? `USDA Zone ${usdaZone}`
    : `Zone ${usdaZone} (${zipCode})`;
}

function buildStudioHref(
  zipCode: string,
  usdaZone: string,
  spaceType: string,
  styleSlug?: string
): string {
  const locationParam = isManualZip(zipCode)
    ? `zone=${encodeURIComponent(usdaZone)}`
    : `zip=${encodeURIComponent(zipCode)}`;
  const stylePart = styleSlug ? `&style=${encodeURIComponent(styleSlug)}` : "";
  return `/studio?${locationParam}&space=${encodeURIComponent(spaceType)}${stylePart}`;
}

function ResultPageContent() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const renderId = typeof params?.id === "string" ? params.id : "";
  const isCheckoutSuccess = searchParams.get("checkout") === "success";
  const initialPlan: PlanCode =
    searchParams.get("plan") === "start_999" ? "start_999" : "complete_1999";

  const [render, setRender] = useState<RenderResponseDto | null>(null);
  const [viewState, setViewState] = useState<"loading" | "ready" | "empty" | "unauthorized">("loading");
  const [pollStep, setPollStep] = useState(0);
  const [selectedPlan, setSelectedPlan] = useState<PlanCode>(initialPlan);
  const [unlockPollExhausted, setUnlockPollExhausted] = useState(false);

  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  const [pdfBusy, setPdfBusy] = useState(false);
  const [hdDownloading, setHdDownloading] = useState(false);
  const [rerenderBusy, setRerenderBusy] = useState(false);
  const [compareBusy, setCompareBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [compareCards, setCompareCards] = useState<Compare4Card[]>([]);

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const trackedPreviewRef = useRef(false);
  const trackedPaymentRef = useRef(false);

  const fetchRenderOnce = useCallback(async (id: string) => {
    const res = await fetch(`/api/renders/${encodeURIComponent(id)}`, {
      cache: "no-store",
      credentials: "include",
    });
    if (res.status === 404 || res.status === 403) {
      return { kind: "empty" as const };
    }
    if (res.status === 401) {
      return { kind: "unauthorized" as const };
    }
    if (!res.ok) {
      return { kind: "empty" as const };
    }
    const data = (await res.json()) as RenderResponseDto;
    return { kind: "ok" as const, data };
  }, []);

  // 3s -> 5s -> 8s 指数退避轮询 GET /api/renders/[id]
  useEffect(() => {
    if (!renderId) {
      setViewState("empty");
      return;
    }

    let cancelled = false;
    let attempt = 0;

    const runPoll = async () => {
      try {
        const result = await fetchRenderOnce(renderId);
        if (cancelled) return;

        if (result.kind === "empty") {
          setViewState("empty");
          return;
        }
        if (result.kind === "unauthorized") {
          setViewState("unauthorized");
          return;
        }

        setRender(result.data);
        setViewState("ready");

        if (
          result.data.status === "succeeded" &&
          !result.data.isUnlocked &&
          !trackedPreviewRef.current
        ) {
          trackedPreviewRef.current = true;
          trackFunnelEvent("free_preview_generated", {
            usda_zone: result.data.usdaZone,
            space_type: result.data.spaceType,
            style_slug: result.data.styleSlug,
          });
        }
        if (
          isCheckoutSuccess &&
          result.data.isUnlocked &&
          !trackedPaymentRef.current
        ) {
          trackedPaymentRef.current = true;
          trackFunnelEvent("payment_completed", {
            usda_zone: result.data.usdaZone,
            space_type: result.data.spaceType,
          });
        }

        if (result.data.status === "queued" || result.data.status === "processing") {
          const delay = POLL_BACKOFF_MS[Math.min(attempt, POLL_BACKOFF_MS.length - 1)];
          attempt += 1;
          setPollStep(attempt);
          pollTimerRef.current = setTimeout(runPoll, delay);
        }
      } catch {
        if (cancelled) return;
        const delay = POLL_BACKOFF_MS[Math.min(attempt, POLL_BACKOFF_MS.length - 1)];
        attempt += 1;
        setPollStep(attempt);
        pollTimerRef.current = setTimeout(runPoll, delay);
      }
    };

    runPoll();

    return () => {
      cancelled = true;
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
      }
    };
  }, [renderId, fetchRenderOnce]);

  // 支付回调 ?checkout=success 竞态兜底：2s 间隔最多轮询 15 次（30s）等待 Webhook 解锁
  useEffect(() => {
    if (
      !isCheckoutSuccess ||
      !renderId ||
      viewState !== "ready" ||
      !render ||
      render.status !== "succeeded" ||
      render.isUnlocked
    ) {
      return;
    }

    let cancelled = false;
    let attempts = 0;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    setUnlockPollExhausted(false);

    const pollUnlock = async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        const result = await fetchRenderOnce(renderId);
        if (cancelled) return;
        if (result.kind === "ok") {
          setRender(result.data);
          if (result.data.isUnlocked) {
            if (!trackedPaymentRef.current) {
              trackedPaymentRef.current = true;
              trackFunnelEvent("payment_completed", {
                usda_zone: result.data.usdaZone,
                space_type: result.data.spaceType,
              });
            }
            return;
          }
        }
      } catch {
        // 忽略偶发网络抖动，继续下一次轮询
      }

      if (attempts >= CHECKOUT_UNLOCK_MAX_ATTEMPTS) {
        if (!cancelled) setUnlockPollExhausted(true);
        return;
      }

      timerId = setTimeout(pollUnlock, CHECKOUT_UNLOCK_POLL_MS);
    };

    timerId = setTimeout(pollUnlock, CHECKOUT_UNLOCK_POLL_MS);

    return () => {
      cancelled = true;
      if (timerId) clearTimeout(timerId);
    };
  }, [
    isCheckoutSuccess,
    renderId,
    viewState,
    render?.status,
    render?.isUnlocked,
    fetchRenderOnce,
  ]);

  // 轮询 4 风格对比板子任务状态
  useEffect(() => {
    const pending = compareCards.filter(
      (card) => card.status === "queued" || card.status === "processing"
    );
    if (pending.length === 0) return;

    const timer = setTimeout(async () => {
      const updates = await Promise.all(
        pending.map(async (card) => {
          try {
            const res = await fetch(`/api/renders/${encodeURIComponent(card.renderId)}`, {
              cache: "no-store",
              credentials: "include",
            });
            if (!res.ok) return null;
            const data = (await res.json()) as RenderResponseDto;
            return {
              renderId: card.renderId,
              status: data.status,
              afterUrl: data.afterUrl,
              hdDownloadUrl: data.hdDownloadUrl,
            };
          } catch {
            return null;
          }
        })
      );

      setCompareCards((prev) =>
        prev.map((card) => {
          const found = updates.find((u) => u && u.renderId === card.renderId);
          if (!found) return card;
          return {
            ...card,
            status: found.status,
            afterUrl: found.afterUrl,
            hdDownloadUrl: found.hdDownloadUrl,
          };
        })
      );
    }, 4000);

    return () => clearTimeout(timer);
  }, [compareCards]);

  async function handleCheckout(planCode: PlanCode) {
    if (!render || checkoutBusy) return;
    setCheckoutBusy(true);
    setCheckoutError(null);
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          planCode,
          renderId: render.renderId,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        checkoutUrl?: string;
        url?: string;
        message?: string;
      };
      if (!res.ok) {
        setCheckoutError(data.message || "Unable to open checkout right now. Please try again.");
        return;
      }
      const redirectUrl = data.checkoutUrl || data.url;
      if (redirectUrl) {
        trackFunnelEvent("checkout_started", {
          plan_code: planCode,
          usda_zone: render.usdaZone,
          space_type: render.spaceType,
        });
        window.location.href = redirectUrl;
      } else {
        setCheckoutError("Checkout link was not returned. Please try again.");
      }
    } catch {
      setCheckoutError("Network error starting checkout. Please try again.");
    } finally {
      setCheckoutBusy(false);
    }
  }

  async function handleDownloadHd() {
    if (!render || hdDownloading) return;
    setHdDownloading(true);
    setActionError(null);
    setActionMessage(null);
    try {
      // 每次点击下载现签新鲜的 15 分钟签名链接，避免页面挂起超过 15 分钟导致链接过期下载成错误 JSON
      const refreshed = await fetchRenderOnce(render.renderId);
      if (refreshed.kind !== "ok" || !refreshed.data.isUnlocked) {
        setActionError("Please refresh or sign in again to download your 2K HD image.");
        return;
      }
      setRender(refreshed.data);
      const freshUrl = refreshed.data.hdDownloadUrl || refreshed.data.afterUrl;
      if (!freshUrl) {
        setActionError("HD image download link is unavailable. Please retry.");
        return;
      }
      window.location.assign(freshUrl);
      setActionMessage("Downloading your 2K watermark-free yard image…");
    } catch {
      setActionError("Unable to start HD download right now. Please try again.");
    } finally {
      setHdDownloading(false);
    }
  }

  async function handleDownloadPdf() {
    if (!render || pdfBusy) return;
    setPdfBusy(true);
    setActionError(null);
    setActionMessage(null);
    try {
      const res = await fetch(`/api/pdf/${encodeURIComponent(render.renderId)}`, {
        credentials: "include",
      });
      const data = (await res.json().catch(() => ({}))) as {
        downloadUrl?: string;
        message?: string;
      };
      if (!res.ok || !data.downloadUrl) {
        setActionError(
          data.message || "USDA Plant Guide PDF requires the Complete Yard Pack ($19.99)."
        );
        return;
      }
      window.open(data.downloadUrl, "_blank", "noopener,noreferrer");
      setActionMessage("Your 1-page USDA Plant Guide PDF is ready.");
    } catch {
      setActionError("Unable to generate PDF right now. Please try again.");
    } finally {
      setPdfBusy(false);
    }
  }

  async function handleFreeRerender() {
    if (!render || rerenderBusy || render.freeRerenderUsed) return;
    setRerenderBusy(true);
    setActionError(null);
    setActionMessage(null);
    try {
      const res = await fetch(`/api/renders/${encodeURIComponent(render.renderId)}/rerender`, {
        method: "POST",
        credentials: "include",
      });
      const data = (await res.json().catch(() => ({}))) as {
        renderId?: string;
        message?: string;
      };
      if (!res.ok || !data.renderId) {
        setActionError(data.message || "Unable to start free alignment re-render.");
        return;
      }
      router.push(`/result/${data.renderId}`);
    } catch {
      setActionError("Network error requesting re-render. Please try again.");
    } finally {
      setRerenderBusy(false);
    }
  }

  async function handleCompare4() {
    if (!render || compareBusy) return;
    setCompareBusy(true);
    setActionError(null);
    setActionMessage(null);
    try {
      const res = await fetch(`/api/renders/${encodeURIComponent(render.renderId)}/compare4`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => ({}))) as {
        items?: Array<{ renderId: string; styleSlug: string; status: "queued" | "failed" }>;
        message?: string;
      };
      if (!res.ok || !data.items) {
        setActionError(
          data.message ||
            "4-Style Comparison requires the Complete Yard Pack with at least 4 designs remaining."
        );
        return;
      }
      setCompareCards(
        data.items.map((item) => ({
          renderId: item.renderId,
          styleSlug: item.styleSlug,
          status: item.status,
        }))
      );
      setActionMessage("4 styles queued! Cards below will update automatically as each finishes.");
    } catch {
      setActionError("Network error starting 4-style comparison. Please try again.");
    } finally {
      setCompareBusy(false);
    }
  }

  // 态 5：空态 / 404 过期或已删除（含未登录找回引导）
  if (viewState === "empty" || viewState === "unauthorized") {
    return (
      <div className={styles.page}>
        <header className={styles.siteHeader}>
          <div className={styles.headerInner}>
            <Link className={styles.brand} href="/">
              <span className={styles.brandMark} />
              TrueYard
            </Link>
          </div>
        </header>

        <main className={styles.centerWrap}>
          <div className={styles.stateCard}>
            <div className={styles.emptyIcon} aria-hidden="true">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M3 3v5h5" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M12 7v5l3 2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <h1 className={styles.stateTitle}>
              {viewState === "unauthorized"
                ? "Sign in to view your private yard preview"
                : "This yard preview has expired or was deleted"}
            </h1>
            <p className={styles.stateSub}>
              {viewState === "unauthorized"
                ? "Homeowner photos are private by default. Verify your email on Find My Order to reopen your designs."
                : "To protect homeowner privacy, free previews auto-delete after 7 days and paid projects after 180 days (or immediately when deleted)."}
            </p>
            <div className={styles.stateActions}>
              <Link className={styles.primaryBtn} href="/studio">
                Upload a New Yard Photo →
              </Link>
              <Link className={styles.secondaryBtn} href="/projects">
                Find My Paid Orders
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // 态 1：加载态（queued / processing）
  if (viewState === "loading" || !render || render.status === "queued" || render.status === "processing") {
    const progressPct = render?.status === "processing" ? Math.min(88, 48 + pollStep * 8) : Math.min(42, 22 + pollStep * 6);
    const spaceLabel = render ? formatTitleCase(render.spaceType).toLowerCase() : "yard";
    return (
      <div className={styles.page}>
        <header className={styles.siteHeader}>
          <div className={styles.headerInner}>
            <Link className={styles.brand} href="/">
              <span className={styles.brandMark} />
              TrueYard
            </Link>
          </div>
        </header>

        <main className={styles.centerWrap}>
          <div className={styles.stateCard} role="status" aria-live="polite">
            {render?.beforeUrl ? (
              <img
                className={`${styles.thumb} ph-no-capture`}
                src={render.beforeUrl}
                alt="Your uploaded yard photo"
              />
            ) : (
              <img
                className={styles.thumb}
                src="/samples/sample-fence-before.jpg"
                alt="Yard design preview placeholder"
              />
            )}
            <h1 className={styles.stateTitle}>Designing your {spaceLabel}…</h1>
            <p className={styles.stateSub}>
              Usually takes 20–35 seconds. Feel free to switch apps or lock your phone — we&apos;ll
              email your ready preview link as soon as it finishes.
            </p>

            <div className={styles.progressTrack}>
              <div className={styles.progressFill} style={{ width: `${progressPct}%` }} />
            </div>

            <ul className={styles.steps}>
              <li className={`${styles.stepItem} ${styles.stepDone}`}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="9" />
                  <path d="m9 12 2 2 4-4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>Preserved house, windows, and fence boundaries</span>
              </li>
              <li className={`${styles.stepItem} ${styles.stepDone}`}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="9" />
                  <path d="m9 12 2 2 4-4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>
                  Filtered native plants for{" "}
                  {render
                    ? isManualZip(render.zipCode)
                      ? `USDA Zone ${render.usdaZone}`
                      : `ZIP ${render.zipCode} (USDA Zone ${render.usdaZone})`
                    : "your USDA Zone"}
                </span>
              </li>
              <li className={`${styles.stepItem} ${styles.stepActive}`}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M12 3a9 9 0 1 0 9 9" strokeLinecap="round" />
                </svg>
                <span>Rendering natural daylight &amp; yard beds…</span>
              </li>
            </ul>

            <div className={styles.stateNote}>
              Your submission is safely locked so duplicate clicks won&apos;t happen.
            </div>
          </div>
        </main>
      </div>
    );
  }

  // 态 4：失败态（不扣额度 + Retry）
  if (render.status === "failed") {
    return (
      <div className={styles.page}>
        <header className={styles.siteHeader}>
          <div className={styles.headerInner}>
            <Link className={styles.brand} href="/">
              <span className={styles.brandMark} />
              TrueYard
            </Link>
          </div>
        </header>

        <main className={styles.centerWrap}>
          <div className={styles.stateCard}>
            <div className={styles.errIcon} aria-hidden="true">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 8v5" strokeLinecap="round" />
                <circle cx="12" cy="16.5" r="0.8" fill="currentColor" />
              </svg>
            </div>
            <h1 className={styles.stateTitle}>Render timed out — nothing was used</h1>
            <p className={styles.stateSub}>
              We automatically retried once, but our image server took longer than expected on this
              photo. Your preview allowance was not consumed.
            </p>
            <div className={styles.stateActions}>
              <Link
                className={styles.primaryBtn}
                href={buildStudioHref(
                  render.zipCode,
                  render.usdaZone,
                  render.spaceType,
                  render.styleSlug
                )}
              >
                Retry Render Now
              </Link>
              <Link className={styles.subtleLink} href="/studio">
                Back to yard settings
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  const spaceTitle = formatTitleCase(render.spaceType);
  const styleTitle = formatTitleCase(render.styleSlug);
  const beforeSrc = render.beforeUrl || "/samples/sample-fence-before.jpg";
  const afterSrc = render.afterUrl || "/samples/sample-fence-after.jpg";

  // 态 2A：支付刚完成跳回，等待 Webhook 1-3 秒落库解锁（不闪现旧付费墙）
  if (!render.isUnlocked && isCheckoutSuccess && !unlockPollExhausted) {
    return (
      <div className={styles.page}>
        <header className={styles.siteHeader}>
          <div className={styles.headerInner}>
            <Link className={styles.brand} href="/">
              <span className={styles.brandMark} />
              TrueYard
            </Link>
            <span className={styles.quotaPill}>Confirming Payment…</span>
          </div>
        </header>

        <main className={styles.centerWrap}>
          <div className={styles.stateCard}>
            <h1 className={styles.stateTitle}>Payment received — unlocking your 2K HD design</h1>
            <p className={styles.stateSub}>
              Removing the preview watermark and preparing your printable USDA Zone {render.usdaZone}{" "}
              Plant Guide PDF. This usually takes 2–4 seconds…
            </p>
          </div>
        </main>
      </div>
    );
  }

  // 态 2：免费付费墙态（768px 轻水印 + 前 2 条植物 + 锁态渐隐 + 吸底购买条）
  if (!render.isUnlocked) {
    const visibleTopTwo = render.plants.slice(0, 2);
    const lockedCount = Math.max(2, render.plantsTotal - visibleTopTwo.length);
    const ctaText =
      selectedPlan === "complete_1999"
        ? "Unlock 40 HD Designs + Plant Guide ($19.99 One-Time)"
        : "Unlock 15 HD Designs ($9.99 One-Time)";
    const mobileCtaText =
      selectedPlan === "complete_1999"
        ? "Unlock 2K HD + PDF ($19.99 One-Time)"
        : "Unlock 15 HD Designs ($9.99 One-Time)";

    return (
      <div className={styles.page}>
        <header className={styles.siteHeader}>
          <div className={styles.headerInner}>
            <Link className={styles.brand} href="/">
              <span className={styles.brandMark} />
              TrueYard
            </Link>
            <span className={styles.freePill}>Free Preview (1 of 1 used)</span>
          </div>
        </header>

        <main className={`${styles.container} ${styles.paywallGrid}`}>
          <section>
            {isCheckoutSuccess ? (
              <div
                className={styles.infoBanner}
                role="status"
                aria-live="polite"
                style={{ marginTop: 0, marginBottom: "var(--space-4)" }}
              >
                {unlockPollExhausted
                  ? "Payment received — your 2K HD unlock is still syncing. Refresh in a moment or check My Projects."
                  : "Confirming your payment & unlocking 2K HD…"}
              </div>
            ) : null}

            <div className={styles.stageHead}>
              <h1>
                Your {spaceTitle} Preview ·{" "}
                {formatLocationLabel(render.zipCode, render.usdaZone)}
              </h1>
              <p>
                Inspect your house and fence first. Unlock the 2K watermark-free image only if you
                love it.
              </p>
            </div>

            <div className={styles.stageCard}>
              <div className={`${styles.sliderWrap} ph-no-capture`}>
                <BeforeAfterSlider
                  beforeSrc={beforeSrc}
                  afterSrc={afterSrc}
                  beforeLabel="Your Photo"
                  afterLabel="768px Preview"
                  autoSweep
                  className="ph-no-capture"
                />
                <div className={styles.watermarkLayer} aria-hidden="true">
                  <div className={styles.wmLine}>TRUEYARD PREVIEW · 768PX</div>
                </div>
              </div>
              <div className={styles.previewNote}>
                <span>
                  <strong>Structure check:</strong> House, windows &amp; fence kept intact.
                </span>
                <span>Free preview auto-deletes after 7 days</span>
              </div>
            </div>

            <div className={styles.plantPreview}>
              <div className={styles.plantTop}>
                <strong>
                  Your USDA Zone {render.usdaZone} Plant Guide ({Math.max(4, render.plantsTotal)}{" "}
                  plants)
                </strong>
                <span className={styles.zoneChip}>
                  {isManualZip(render.zipCode)
                    ? `USDA Zone ${render.usdaZone}`
                    : `ZIP ${render.zipCode}`}
                </span>
              </div>

              {visibleTopTwo.map((plant, idx) => (
                <div className={styles.plantRow} key={plant.id}>
                  <div>
                    <div className={styles.plantName}>
                      {idx + 1}. {plant.commonName}
                    </div>
                    <div className={styles.plantLatin}>{plant.scientificName}</div>
                  </div>
                  <div className={styles.plantMeta}>
                    {formatSun(plant.sun)} · {plant.matureHeightFt} ft
                  </div>
                </div>
              ))}

              <div className={styles.lockedZone}>
                <div className={styles.plantRow}>
                  <div>
                    <div className={styles.plantName}>3. Zone-Adapted Accent Perennial</div>
                    <div className={styles.plantLatin}>Filtered for USDA Zone {render.usdaZone}</div>
                  </div>
                  <div className={styles.plantMeta}>Full Sun · Low Water</div>
                </div>
                <div className={styles.plantRow}>
                  <div>
                    <div className={styles.plantName}>
                      4. +{Math.max(1, lockedCount - 1)} more hardy border selections
                    </div>
                    <div className={styles.plantLatin}>Nursery Latin names &amp; mature size</div>
                  </div>
                  <div className={styles.plantMeta}>Printable 1-Page PDF</div>
                </div>
                <div className={styles.fadeCurtain}>
                  <span className={styles.lockPill}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <rect x="4" y="11" width="16" height="10" rx="2" />
                      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                    </svg>
                    Full printable PDF included in Complete Plan
                  </span>
                </div>
              </div>
            </div>
          </section>

          <aside className={styles.paywallCard} id="checkout-card">
            <div className={styles.hookTag}>
              Ready for{" "}
              {isManualZip(render.zipCode)
                ? `USDA Zone ${render.usdaZone}`
                : `ZIP ${render.zipCode}`}{" "}
              · Instant 2K HD Unlock
            </div>
            <h2>Remove watermark &amp; compare 4 styles on your yard</h2>
            <p className={styles.paywallLead}>
              Pay once — never a monthly subscription. Your email is pre-filled for 1-tap checkout.
            </p>

            <div className={styles.miniBoard} aria-hidden="true">
              {DEFAULT_SAMPLE_BOARD.map((item, idx) => (
                <img key={idx} src={item.src} alt="" />
              ))}
            </div>

            <div className={styles.tierList}>
              <label
                className={`${styles.tierOpt} ${
                  selectedPlan === "complete_1999" ? styles.tierOptSelected : ""
                }`}
              >
                <div className={styles.tierHead}>
                  <span className={styles.tierName}>
                    <input
                      type="radio"
                      name="pack"
                      checked={selectedPlan === "complete_1999"}
                      onChange={() => setSelectedPlan("complete_1999")}
                    />
                    Complete Yard Pack <span className={styles.popBadge}>Most Popular</span>
                  </span>
                  <span className={styles.tierPrice}>$19.99</span>
                </div>
                <div className={styles.tierDesc}>
                  40 HD watermark-free designs · 4-Style Side-by-Side Board · Printable USDA Zone{" "}
                  {render.usdaZone} Plant Guide PDF · 180-day cloud download access
                </div>
              </label>

              <label
                className={`${styles.tierOpt} ${
                  selectedPlan === "start_999" ? styles.tierOptSelected : ""
                }`}
              >
                <div className={styles.tierHead}>
                  <span className={styles.tierName}>
                    <input
                      type="radio"
                      name="pack"
                      checked={selectedPlan === "start_999"}
                      onChange={() => setSelectedPlan("start_999")}
                    />
                    Starter Pack
                  </span>
                  <span className={styles.tierPrice}>$9.99</span>
                </div>
                <div className={styles.tierDesc}>
                  15 HD watermark-free designs · All 12 styles · 180-day cloud download access
                </div>
              </label>
            </div>

            <button
              type="button"
              className={styles.primaryBtn}
              disabled={checkoutBusy}
              onClick={() => handleCheckout(selectedPlan)}
            >
              {checkoutBusy ? "Opening Secure Checkout…" : ctaText}
            </button>

            {checkoutError ? <div className={styles.errorBanner}>{checkoutError}</div> : null}

            <div className={styles.payTrustStrip}>
              One-time payment · Never renews · 14-day instant refund if unused
            </div>
            <div className={styles.payMethods}>
              Apple Pay · Google Pay · Credit / Debit Card · Email pre-filled
            </div>

            <ul className={styles.reassureList}>
              <li>
                <svg className={styles.reassureIcon} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="9" />
                  <path d="m9 12 2 2 4-4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>
                  <strong>180-day download window:</strong> Download your HD files anytime within
                  180 days before privacy auto-cleanup.
                </span>
              </li>
              <li>
                <svg className={styles.reassureIcon} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="4" y="11" width="16" height="10" rx="2" />
                  <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                </svg>
                <span>
                  <strong>Private by default:</strong> House photos never train AI &amp; delete with
                  1 click.
                </span>
              </li>
            </ul>

            <div className={styles.sampleLink}>
              Want to inspect a sample USDA Plant Guide first?{" "}
              <Link href="/backyard-design-zone-8b">View sample</Link>
            </div>
          </aside>
        </main>

        <div className={styles.mobileStickyBuy}>
          <button
            type="button"
            className={styles.primaryBtn}
            disabled={checkoutBusy}
            onClick={() => handleCheckout(selectedPlan)}
          >
            {checkoutBusy ? "Opening Checkout…" : mobileCtaText}
          </button>
          <div className={styles.payTrustStrip}>One-time · Zero subscriptions · Apple Pay / Card</div>
        </div>
      </div>
    );
  }

  // 态 3：高清解锁态（2K 无水印下载 + 完整 4-6 条 USDA 植物 + PDF + 偏移重跑 1 次 + 4 风格对比）
  return (
    <div className={styles.page}>
      <header className={styles.siteHeader}>
        <div className={styles.headerInner}>
          <Link className={styles.brand} href="/">
            <span className={styles.brandMark} />
            TrueYard
          </Link>
          <Link className={styles.quotaPill} href="/projects">
            HD Unlocked · My Projects
          </Link>
        </div>
      </header>

      <div className={styles.noticeBar}>
        <div className={styles.container}>
          <strong>
            Visual inspiration &amp; USDA Zone {render.usdaZone} plant reference only
          </strong>{" "}
          — not a construction blueprint or contractor quote.
        </div>
      </div>

      <main className={styles.container}>
        <div className={styles.pageHead}>
          <div>
            <h1>
              Your {spaceTitle} Ideas ·{" "}
              {formatLocationLabel(render.zipCode, render.usdaZone)}
            </h1>
            <div className={styles.pageSub}>
              {styleTitle}
              {render.lowMaintenance ? " · Low-Maintenance Hardscape" : ""} · HD Watermark-Free
            </div>
          </div>
          <div className={styles.headActions}>
            <Link
              className={styles.secondaryBtn}
              href={buildStudioHref(render.zipCode, render.usdaZone, render.spaceType)}
            >
              Try Another Style
            </Link>
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={hdDownloading}
              onClick={handleDownloadHd}
            >
              {hdDownloading ? "Preparing 2K HD…" : "Download 2K HD Image"}
            </button>
          </div>
        </div>

        {actionMessage ? <div className={styles.infoBanner}>{actionMessage}</div> : null}
        {actionError ? <div className={styles.errorBanner}>{actionError}</div> : null}

        <div className={styles.mainGrid}>
          <div className={styles.stageCard}>
            <div className={`${styles.sliderWrap} ph-no-capture`}>
              <BeforeAfterSlider
                beforeSrc={beforeSrc}
                afterSrc={afterSrc}
                beforeLabel="Before"
                afterLabel="HD · Unlocked"
                autoSweep
                className="ph-no-capture"
              />
            </div>
            <div className={styles.stageFoot}>
              <span>Saved for 180 days (download anytime before privacy auto-cleanup)</span>
              <button
                className={styles.driftLink}
                type="button"
                disabled={render.freeRerenderUsed || rerenderBusy}
                onClick={handleFreeRerender}
              >
                {render.freeRerenderUsed
                  ? "Free alignment re-render used"
                  : rerenderBusy
                    ? "Starting free re-render…"
                    : "House or fence shifted? Re-render free (1/photo)"}
              </button>
            </div>
          </div>

          <aside className={styles.plantCard}>
            <div className={styles.plantHead}>
              <h2>USDA Plant Guide</h2>
              <span className={styles.zoneChip}>
                {isManualZip(render.zipCode)
                  ? `USDA Zone ${render.usdaZone}`
                  : `Zone ${render.usdaZone} · ${render.zipCode}`}
              </span>
            </div>
            {render.plants.map((plant, idx) => (
              <div className={styles.plantRow} key={plant.id}>
                <div>
                  <div className={styles.plantName}>
                    {idx + 1}. {plant.commonName}
                  </div>
                  <div className={styles.plantLatin}>{plant.scientificName}</div>
                </div>
                <div className={styles.plantMeta}>
                  {formatSun(plant.sun)} · {plant.matureHeightFt} ft
                  <br />
                  {formatCareSummary(plant)}
                </div>
              </div>
            ))}
            <button
              className={`${styles.primaryBtn} ${styles.pdfBtn}`}
              type="button"
              disabled={pdfBusy}
              onClick={handleDownloadPdf}
            >
              {pdfBusy ? "Preparing 1-Page PDF…" : "Download USDA Plant Guide PDF"}
            </button>
          </aside>
        </div>

        <section className={styles.boardSec}>
          <div className={styles.boardHead}>
            <h2>4-Style Side-by-Side Comparison Board</h2>
            <button
              className={styles.secondaryBtn}
              type="button"
              disabled={compareBusy}
              onClick={handleCompare4}
            >
              {compareBusy ? "Queueing 4 Styles…" : "Generate 4 Styles (uses 4 designs)"}
            </button>
          </div>
          <div className={styles.boardGrid}>
            {compareCards.length > 0
              ? compareCards.map((card) => (
                  <div className={styles.boardItem} key={card.renderId}>
                    <div className={`${styles.boardImgWrap} ph-no-capture`}>
                      {card.afterUrl ? (
                        <img
                          className="ph-no-capture"
                          src={card.afterUrl}
                          alt={`${formatTitleCase(card.styleSlug)} style`}
                        />
                      ) : (
                        <div className={styles.boardPlaceholder}>
                          {card.status === "failed"
                            ? "Failed (1 design refunded)"
                            : "Rendering style…"}
                        </div>
                      )}
                    </div>
                    <div className={styles.boardCap}>
                      <span>{formatTitleCase(card.styleSlug)}</span>
                      {card.status === "succeeded" ? (
                        <Link
                          className={styles.boardActionLink}
                          href={`/result/${card.renderId}`}
                        >
                          Open
                        </Link>
                      ) : (
                        <span>{formatTitleCase(card.status)}</span>
                      )}
                    </div>
                  </div>
                ))
              : DEFAULT_SAMPLE_BOARD.map((item, idx) => (
                  <div className={styles.boardItem} key={idx}>
                    <div className={styles.boardImgWrap}>
                      <img src={item.src} alt={`${item.label} example`} />
                    </div>
                    <div className={styles.boardCap}>
                      <span>{item.label}</span>
                      <span>Example</span>
                    </div>
                  </div>
                ))}
          </div>
        </section>
      </main>
    </div>
  );
}

export default function ResultPage() {
  return (
    <Suspense fallback={null}>
      <ResultPageContent />
    </Suspense>
  );
}
