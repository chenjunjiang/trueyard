"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { BeforeAfterSlider } from "@/components/BeforeAfterSlider";
import styles from "./home.module.css";

type SampleKey = "fence" | "brick" | "garden";

interface SampleConfig {
  key: SampleKey;
  label: string;
  before: string;
  after: string;
}

const SAMPLES: SampleConfig[] = [
  {
    key: "fence",
    label: "Wood Fence Backyard",
    before: "/samples/sample-fence-before.jpg",
    after: "/samples/sample-fence-after.jpg",
  },
  {
    key: "brick",
    label: "Brick Front Yard",
    before: "/samples/sample-brick-before.jpg",
    after: "/samples/sample-brick-after.jpg",
  },
  {
    key: "garden",
    label: "Overgrown Garden",
    before: "/samples/sample-garden-before.jpg",
    after: "/samples/sample-garden-after.jpg",
  },
];

const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const PENDING_PHOTO_KEY = "trueyard_pending_photo";

/** 在浏览器端压缩长边至 <= 1600px JPEG 并转为 DataURL，便于跨路由无缝带入 /studio 预览与直传。 */
async function compressImageToDataUrl(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not read image file."));
      el.src = objectUrl;
    });

    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
    const targetWidth = Math.max(1, Math.round(img.width * scale));
    const targetHeight = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas context unavailable.");
    }
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export default function HomePage() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [activeSampleKey, setActiveSampleKey] = useState<SampleKey>("fence");
  const [isDragging, setIsDragging] = useState(false);
  const [isPreparing, setIsPreparing] = useState(false);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const activeSample =
    SAMPLES.find((item) => item.key === activeSampleKey) ?? SAMPLES[0];

  const handleSelectedFile = async (file: File) => {
    setUploadError(null);

    if (!ALLOWED_TYPES.has(file.type)) {
      setUploadError(
        "Unsupported file type. Please upload a JPG, PNG, or WebP photo."
      );
      return;
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
      setUploadError(
        `This photo is ${sizeMb} MB. Please upload a JPG, PNG, or WebP under 20 MB.`
      );
      return;
    }

    setSelectedFileName(file.name);
    setIsPreparing(true);

    try {
      const dataUrl = await compressImageToDataUrl(file);
      try {
        window.sessionStorage.setItem(
          PENDING_PHOTO_KEY,
          JSON.stringify({
            name: file.name,
            size: file.size,
            type: "image/jpeg",
            dataUrl,
          })
        );
      } catch {
        // 若浏览器隐私模式或 sessionStorage 空间受限，则不阻塞跳转，在 /studio 重新选择即可
      }
      router.push("/studio");
    } catch {
      setUploadError(
        "We could not read that image. Please try another JPG, PNG, or WebP photo."
      );
      setIsPreparing(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void handleSelectedFile(file);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleSelectedFile(file);
    }
  };

  const handleHeroCtaClick = () => {
    if (selectedFileName) {
      router.push("/studio");
      return;
    }
    fileInputRef.current?.click();
  };

  return (
    <>
      <header className={styles.siteHeader}>
        <div className={`${styles.container} ${styles.headerInner}`}>
          <Link className={styles.brand} href="/">
            <span className={styles.brandMark} aria-hidden="true" />
            TrueYard
          </Link>
          <nav className={styles.navLinks} aria-label="Main navigation">
            <a href="#examples">Examples</a>
            <a href="#how-it-works">How it works</a>
            <Link href="/pricing">Pricing</Link>
            <a href="#faq">FAQ</a>
            <Link href="/projects">My Projects</Link>
          </nav>
          <Link className={styles.navMobile} href="/pricing">
            Pricing
          </Link>
        </div>
      </header>

      <main>
        {/* HERO：桌面全宽实景舞台 + 手机 390px 一屏闭环 */}
        <section className={styles.heroSection}>
          <div className={styles.container}>
            <div className={styles.heroStage}>
              <div className={styles.heroOverlay}>
                <div className={styles.heroCopy}>
                  <h1>
                    Redesign your yard from <em>one photo</em>.
                  </h1>
                  <p>
                    Keep your house and fence intact. Get realistic ideas &amp;
                    a USDA zone plant guide — zero subscriptions.
                  </p>
                </div>

                <div className={styles.uploadCard} aria-label="Upload yard photo">
                  <div className={styles.uploadCardHead}>
                    <span>Step 1 · Upload your yard</span>
                    <span className={styles.freeBadge}>1st preview free</span>
                  </div>

                  <label
                    className={`${styles.dropArea} ${
                      isDragging ? styles.dropAreaDragging : ""
                    }`}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={handleDrop}
                  >
                    <span className={styles.dropIcon} aria-hidden="true">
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
                    <span className={styles.dropCopy}>
                      <strong>
                        {isPreparing
                          ? "Preparing your photo..."
                          : selectedFileName ?? "Tap or drop 1 yard photo"}
                      </strong>
                      <span>JPG, PNG, WebP · up to 20 MB</span>
                    </span>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      hidden
                      onChange={handleFileChange}
                    />
                  </label>

                  {uploadError ? (
                    <p className={styles.uploadError} role="alert">
                      {uploadError}
                    </p>
                  ) : null}

                  <button
                    className={styles.primaryBtn}
                    type="button"
                    disabled={isPreparing}
                    onClick={handleHeroCtaClick}
                  >
                    {isPreparing ? "Opening Studio..." : "Preview My Yard Free"}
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

                  <div className={styles.microTrust}>
                    <span>
                      <svg
                        className={`${styles.iconSm} ${styles.trustIcon}`}
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <circle cx="12" cy="12" r="9" />
                        <path d="m8.5 12.5 2.5 2.5 4.5-5" />
                      </svg>
                      One-time $9.99 / $19.99
                    </span>
                    <span>
                      <svg
                        className={`${styles.iconSm} ${styles.trustIcon}`}
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <rect x="5" y="11" width="14" height="10" rx="2" />
                        <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                      </svg>
                      Never trains AI
                    </span>
                  </div>
                </div>
              </div>

              <div className={styles.heroCompareWrap}>
                <BeforeAfterSlider
                  beforeSrc={activeSample.before}
                  afterSrc={activeSample.after}
                  beforeLabel="Before · Real Photo"
                  afterLabel="After · House & Fence Intact"
                  autoSweep
                />
                <div
                  className={styles.sampleSwitcher}
                  role="tablist"
                  aria-label="Switch real yard examples"
                >
                  {SAMPLES.map((sample) => (
                    <button
                      key={sample.key}
                      type="button"
                      role="tab"
                      aria-selected={sample.key === activeSampleKey}
                      className={`${styles.sampleBtn} ${
                        sample.key === activeSampleKey
                          ? styles.sampleBtnActive
                          : ""
                      }`}
                      onClick={() => setActiveSampleKey(sample.key)}
                    >
                      {sample.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className={styles.stageScrim} aria-hidden="true" />
            </div>

            <div className={styles.tapHint}>
              <span>
                <strong>Tip:</strong> Drag the handle or tap anywhere on the
                photo to toggle Before / After. Step 2 lets you enter your
                5-digit US ZIP code and style.
              </span>
              <span>Real homeowner photo · Unretouched output</span>
            </div>
          </div>
        </section>

        {/* REAL SAMPLE & USDA PLANT GUIDE */}
        <section className={styles.section} id="examples">
          <div className={styles.container}>
            <div className={styles.sectionHead}>
              <div className={styles.eyebrow}>
                Real output · Code-filtered plants
              </div>
              <h2 className={styles.sectionHeading}>
                Ideas that actually grow in your ZIP code
              </h2>
              <p className={styles.sectionLead}>
                Instead of guessing tropical palms for a freezing yard, TrueYard
                maps your 5-digit US ZIP code to your official USDA Hardiness
                Zone and filters a real plant dataset by code.
              </p>
            </div>

            <div className={styles.zoneShowcase}>
              <div className={styles.zonePhotoPair}>
                <div className={styles.zonePhotoCard}>
                  <img
                    src="/samples/sample-garden-before.jpg"
                    alt="Before: overgrown yard behind black iron fence"
                    loading="lazy"
                  />
                  <div className={styles.zonePhotoCap}>
                    Before · Original homeowner photo
                  </div>
                </div>
                <div className={styles.zonePhotoCard}>
                  <img
                    src="/samples/sample-garden-after.jpg"
                    alt="After: tidy lawn, stepping stones, and native shrubs keeping iron fence intact"
                    loading="lazy"
                  />
                  <div className={styles.zonePhotoCap}>
                    After · Iron fence &amp; stucco walls untouched
                  </div>
                </div>
              </div>

              <div className={styles.plantSheet}>
                <div className={styles.plantSheetHead}>
                  <div>
                    <strong>Sample USDA Plant Reference</strong>
                    <div className={styles.plantLatin}>
                      Austin, TX (ZIP 78704) · Low-Maintenance Hardscape
                    </div>
                  </div>
                  <span className={styles.zonePill}>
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
                    USDA Zone 8b
                  </span>
                </div>

                <div className={styles.plantRow}>
                  <div>
                    <div className={styles.plantName}>1. Texas Sage</div>
                    <div className={styles.plantLatin}>
                      Leucophyllum frutescens
                    </div>
                  </div>
                  <div className={styles.plantMeta}>
                    Full Sun · 4–5 ft
                    <br />
                    Low Water
                  </div>
                </div>
                <div className={styles.plantRow}>
                  <div>
                    <div className={styles.plantName}>2. Gulf Muhly Grass</div>
                    <div className={styles.plantLatin}>
                      Muhlenbergia capillaris
                    </div>
                  </div>
                  <div className={styles.plantMeta}>
                    Full Sun · 3 ft
                    <br />
                    Drought Tolerant
                  </div>
                </div>
                <div className={styles.plantRow}>
                  <div>
                    <div className={styles.plantName}>3. Red Yucca</div>
                    <div className={styles.plantLatin}>
                      Hesperaloe parviflora
                    </div>
                  </div>
                  <div className={styles.plantMeta}>
                    Full Sun · 3–4 ft
                    <br />
                    Low Maintenance
                  </div>
                </div>

                <div className={styles.disclaimerNote}>
                  <strong>
                    Visual inspiration only — not a construction blueprint.
                  </strong>{" "}
                  TrueYard provides design direction and regional plant
                  references, without fabricated contractor pricing.
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* HOW IT WORKS */}
        <section className={styles.section} id="how-it-works">
          <div className={styles.container}>
            <div className={styles.sectionHead}>
              <div className={styles.eyebrow}>How it works</div>
              <h2 className={styles.sectionHeading}>
                From phone photo to realistic yard plan in 3 steps
              </h2>
            </div>

            <div className={styles.stepsGrid}>
              <div className={styles.stepItem}>
                <div className={styles.stepNum}>01</div>
                <h3>Upload 1 photo &amp; your US ZIP code</h3>
                <p>
                  We detect your USDA hardiness zone and keep your house,
                  windows, and fence intact automatically — no tedious manual
                  masking.
                </p>
              </div>
              <div className={styles.stepItem}>
                <div className={styles.stepNum}>02</div>
                <h3>Inspect 1 free preview on your own yard</h3>
                <p>
                  Drag or tap the Before/After slider on your actual photo first
                  to verify your house didn&apos;t warp before spending a
                  dollar.
                </p>
              </div>
              <div className={styles.stepItem}>
                <div className={styles.stepNum}>03</div>
                <h3>Unlock a one-time pack</h3>
                <p>
                  Download HD watermark-free designs, compare 4 styles side by
                  side, and export your printable USDA Zone Plant Reference PDF.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* BIGGEST WORRY */}
        <section className={styles.section}>
          <div className={styles.container}>
            <div className={styles.worryBox}>
              <div>
                <div className={styles.eyebrow}>
                  Built for homeowners, not subscriptions
                </div>
                <h2 className={styles.sectionHeading}>
                  Worried AI will redraw your house or trap you in a monthly
                  bill?
                </h2>
                <p className={styles.sectionLead}>
                  You only renovate your yard once every few years. You
                  shouldn&apos;t have to remember to cancel a $25/month
                  subscription just to compare a few ideas.
                </p>
              </div>
              <ul className={styles.worryList}>
                <li>
                  <svg
                    className={`${styles.iconMd} ${styles.trustIcon}`}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="9" />
                    <path d="m8.5 12.5 2.5 2.5 4.5-5" />
                  </svg>
                  <span>
                    <strong>Verify on your own yard first:</strong> Every
                    homeowner gets 1 free watermarked preview before buying
                    anything.
                  </span>
                </li>
                <li>
                  <svg
                    className={`${styles.iconMd} ${styles.trustIcon}`}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="9" />
                    <path d="m8.5 12.5 2.5 2.5 4.5-5" />
                  </svg>
                  <span>
                    <strong>Strictly one-time payment:</strong> Pay $9.99 or
                    $19.99 once. Never auto-renews, ever.
                  </span>
                </li>
                <li>
                  <svg
                    className={`${styles.iconMd} ${styles.trustIcon}`}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="9" />
                    <path d="m8.5 12.5 2.5 2.5 4.5-5" />
                  </svg>
                  <span>
                    <strong>Private by default:</strong> Your house photos are
                    never used to train AI models and auto-delete after 7 days
                    (free) or 180 days (paid), or anytime with one click.
                  </span>
                </li>
              </ul>
            </div>
          </div>
        </section>

        {/* PRICING */}
        <section className={styles.section} id="pricing">
          <div className={styles.container}>
            <div className={styles.sectionHead}>
              <div className={styles.eyebrow}>Transparent pricing</div>
              <h2 className={styles.sectionHeading}>
                One-time project packs. Zero subscriptions.
              </h2>
              <p className={styles.sectionLead}>
                Start with 1 free watermarked preview of your own yard. Upgrade
                only if you like what you see.
              </p>
            </div>

            <div className={styles.pricingGrid}>
              <div className={styles.plan}>
                <div className={styles.planTop}>
                  <div className={styles.planName}>Start Pack</div>
                </div>
                <div className={styles.priceLine}>
                  <span className={styles.priceNum}>$9.99</span>
                  <span className={styles.priceSub}>USD · one-time</span>
                </div>
                <ul className={styles.planFeatures}>
                  <li>
                    <svg
                      className={`${styles.iconSm} ${styles.trustIcon}`}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m5 12 5 5L20 7" />
                    </svg>
                    <span>15 HD watermark-free yard designs</span>
                  </li>
                  <li>
                    <svg
                      className={`${styles.iconSm} ${styles.trustIcon}`}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m5 12 5 5L20 7" />
                    </svg>
                    <span>House &amp; fence kept intact automatically</span>
                  </li>
                  <li>
                    <svg
                      className={`${styles.iconSm} ${styles.trustIcon}`}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m5 12 5 5L20 7" />
                    </svg>
                    <span>All 12 styles + Low-Maintenance Hardscape toggle</span>
                  </li>
                  <li>
                    <svg
                      className={`${styles.iconSm} ${styles.trustIcon}`}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m5 12 5 5L20 7" />
                    </svg>
                    <span>
                      Valid for 180 days · 14-day instant refund if unused
                    </span>
                  </li>
                </ul>
                <div className={styles.planCtaWrap}>
                  <Link
                    className={styles.secondaryBtn}
                    href="/studio?plan=start_999"
                  >
                    Start with Free Preview
                  </Link>
                </div>
              </div>

              <div className={`${styles.plan} ${styles.planFeatured}`}>
                <div className={styles.planTop}>
                  <div className={styles.planName}>Complete Yard Plan</div>
                  <span className={styles.popTag}>Most Popular</span>
                </div>
                <div className={styles.priceLine}>
                  <span className={styles.priceNum}>$19.99</span>
                  <span className={styles.priceSub}>USD · one-time</span>
                </div>
                <ul className={styles.planFeatures}>
                  <li>
                    <svg
                      className={`${styles.iconSm} ${styles.trustIcon}`}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m5 12 5 5L20 7" />
                    </svg>
                    <span>40 HD watermark-free yard designs</span>
                  </li>
                  <li>
                    <svg
                      className={`${styles.iconSm} ${styles.trustIcon}`}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m5 12 5 5L20 7" />
                    </svg>
                    <span>4-Style Side-by-Side Comparison Board</span>
                  </li>
                  <li>
                    <svg
                      className={`${styles.iconSm} ${styles.trustIcon}`}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m5 12 5 5L20 7" />
                    </svg>
                    <span>
                      Downloadable USDA Zone Plant Reference PDF (Latin names,
                      sun &amp; mature size)
                    </span>
                  </li>
                  <li>
                    <svg
                      className={`${styles.iconSm} ${styles.trustIcon}`}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m5 12 5 5L20 7" />
                    </svg>
                    <span>
                      Multi-angle support · 180-day access · 14-day instant
                      refund if unused
                    </span>
                  </li>
                </ul>
                <div className={styles.planCtaWrap}>
                  <Link
                    className={styles.primaryBtn}
                    href="/studio?plan=complete_1999"
                  >
                    Preview My Yard Free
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
                  </Link>
                </div>
              </div>
            </div>

            <div className={styles.freeStrip}>
              Free Preview ($0): 1 watermarked 768px preview of your own yard +
              Before/After slider (verified email required to prevent bot
              abuse).
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section className={styles.section} id="faq">
          <div className={styles.container}>
            <div className={styles.sectionHead}>
              <div className={styles.eyebrow}>FAQ</div>
              <h2 className={styles.sectionHeading}>
                Honest answers before you upload
              </h2>
            </div>

            <div className={styles.faqList}>
              <details className={styles.faqItem} open>
                <summary className={styles.faqSummary}>
                  Is this a subscription?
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
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </summary>
                <p className={styles.faqAnswer}>
                  No. Every pack is a single one-time USD payment ($9.99 or
                  $19.99). We never auto-renew or store your card for recurring
                  charges.
                </p>
              </details>

              <details className={styles.faqItem}>
                <summary className={styles.faqSummary}>
                  Will it move my house, windows, or fence?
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
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </summary>
                <p className={styles.faqAnswer}>
                  Our pipeline is tuned to keep existing buildings and fences
                  intact. You get 1 free preview on your own yard to verify
                  before paying; paid users can report structural drift for an
                  automatic 1-design refund.
                </p>
              </details>

              <details className={styles.faqItem}>
                <summary className={styles.faqSummary}>
                  Are the plant suggestions accurate for my climate?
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
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </summary>
                <p className={styles.faqAnswer}>
                  Yes. Your 5-digit US ZIP code maps to your official USDA
                  Hardiness Zone, and our plant list is filtered by code from a
                  real USDA zone dataset — not guessed by AI.
                </p>
              </details>

              <details className={styles.faqItem}>
                <summary className={styles.faqSummary}>
                  Is this a construction blueprint or contractor quote?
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
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </summary>
                <p className={styles.faqAnswer}>
                  No. TrueYard provides visual inspiration and a regional plant
                  reference guide. Always consult a licensed landscaper for
                  grading, drainage, permits, and accurate local pricing.
                </p>
              </details>

              <details className={styles.faqItem}>
                <summary className={styles.faqSummary}>
                  What is your refund &amp; privacy policy?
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
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </summary>
                <p className={styles.faqAnswer}>
                  Unused paid packs (0 designs generated) qualify for an
                  automatic full refund within 14 days. Photos are never used to
                  train AI models and can be permanently deleted anytime from{" "}
                  <Link href="/projects">/projects</Link>.
                </p>
              </details>
            </div>
          </div>
        </section>
      </main>

      <footer className={styles.siteFooter}>
        <div className={`${styles.container} ${styles.footerInner}`}>
          <div>
            © 2026 TrueYard ·{" "}
            <a href="mailto:support@trueyardai.com">support@trueyardai.com</a>
          </div>
          <div className={styles.footerLinks}>
            <Link href="/backyard-design-zone-8b">Zone 8b Ideas</Link>
            <Link href="/backyard-design-zone-7a">Zone 7a Ideas</Link>
            <Link href="/privacy">Privacy Policy</Link>
            <Link href="/terms">Terms of Use</Link>
            <Link href="/refund">14-Day Refund Policy</Link>
            <Link href="/projects">My Projects</Link>
          </div>
        </div>
      </footer>
    </>
  );
}
