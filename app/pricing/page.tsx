import type { Metadata } from "next";
import Link from "next/link";
import styles from "./pricing.module.css";

export const metadata: Metadata = {
  title: "Pricing — One-Time Yard Packs, Zero Subscriptions | TrueYard",
  description:
    "Start with 1 free preview on your own yard photo. Unlock Starter Pack ($9.99 · 15 HD designs) or Complete Yard Pack ($19.99 · 40 HD designs + 4-Style Compare + USDA Plant List PDF). One-time payment, zero subscriptions, 14-day unused refund.",
  alternates: {
    canonical: "/pricing",
  },
};

function CheckIcon() {
  return (
    <svg
      className={styles.checkIcon}
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      aria-hidden="true"
    >
      <path d="m5 13 4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function PricingPage() {
  return (
    <div className={styles.page}>
      <header className={styles.siteHeader}>
        <div className={`${styles.container} ${styles.headerInner}`}>
          <Link className={styles.brand} href="/">
            <span className={styles.brandMark} />
            TrueYard
          </Link>
          <nav className={styles.navLinks} aria-label="Primary">
            <Link href="/">Home</Link>
            <Link href="/studio">Try Free Preview</Link>
            <Link href="/projects">Find My Order</Link>
          </nav>
        </div>
      </header>

      <main className={styles.container}>
        <section className={styles.hero}>
          <div className={styles.eyebrow}>One-time payment, zero subscriptions</div>
          <h1>Pay once for your yard project. Never a subscription.</h1>
          <p className={styles.lead}>
            Every homeowner starts with 1 free watermarked preview on their own yard photo. Upgrade
            only if your house and fence stay intact and you love the direction.
          </p>
        </section>

        <section className={styles.plans} aria-label="One-time pricing packs">
          <article className={styles.plan}>
            <div className={styles.planTop}>
              <div className={styles.planName}>Free 1st Preview</div>
              <span className={styles.freeTag}>No Card</span>
            </div>
            <div className={styles.priceRow}>
              <span className={styles.priceNum}>$0</span>
              <span className={styles.priceSub}>USD · 1 free try</span>
            </div>
            <ul className={styles.feats}>
              <li>
                <CheckIcon />
                <span>1 watermarked 768px preview on your own yard photo</span>
              </li>
              <li>
                <CheckIcon />
                <span>House, windows &amp; fence kept intact automatically</span>
              </li>
              <li>
                <CheckIcon />
                <span>5-digit US ZIP → USDA Hardiness Zone check + top 2 plants</span>
              </li>
              <li>
                <CheckIcon />
                <span>Auto-deletes after 7 days for homeowner privacy</span>
              </li>
            </ul>
            <Link className={styles.secondaryBtn} href="/studio">
              Try Free Preview Now
            </Link>
            <div className={styles.payNote}>
              No credit card required · Upgrade only if you love your preview
            </div>
          </article>

          <article className={styles.plan}>
            <div className={styles.planTop}>
              <div className={styles.planName}>Starter Pack</div>
            </div>
            <div className={styles.priceRow}>
              <span className={styles.priceNum}>$9.99</span>
              <span className={styles.priceSub}>USD · one-time</span>
            </div>
            <ul className={styles.feats}>
              <li>
                <CheckIcon />
                <span>15 HD watermark-free yard designs (2K resolution)</span>
              </li>
              <li>
                <CheckIcon />
                <span>House, windows &amp; fence kept intact automatically</span>
              </li>
              <li>
                <CheckIcon />
                <span>All 12 styles + Low-Maintenance Hardscape toggle</span>
              </li>
              <li>
                <CheckIcon />
                <span>180-day cloud download access · One-time payment, zero subscriptions</span>
              </li>
            </ul>
            <Link className={styles.secondaryBtn} href="/studio?plan=start_999">
              Start Free Preview · $9.99 Later
            </Link>
            <div className={styles.payNote}>
              No charge today · Pay $9.99 one-time only if you like your preview · 14-day unused
              refund
            </div>
          </article>

          <article className={`${styles.plan} ${styles.planFeatured}`}>
            <div className={styles.planTop}>
              <div className={styles.planName}>Complete Yard Pack</div>
              <span className={styles.pop}>Most Popular</span>
            </div>
            <div className={styles.priceRow}>
              <span className={styles.priceNum}>$19.99</span>
              <span className={styles.priceSub}>USD · one-time</span>
            </div>
            <ul className={styles.feats}>
              <li>
                <CheckIcon />
                <span>40 HD watermark-free yard designs (2K resolution)</span>
              </li>
              <li>
                <CheckIcon />
                <span>4-Style Side-by-Side Comparison Board</span>
              </li>
              <li>
                <CheckIcon />
                <span>
                  Downloadable USDA Zone Plant List PDF (Latin names, sun &amp; mature size)
                </span>
              </li>
              <li>
                <CheckIcon />
                <span>Multi-angle yard support · 180-day download access · Never renews</span>
              </li>
            </ul>
            <Link className={styles.primaryBtn} href="/studio?plan=complete_1999">
              Start Free Preview · $19.99 Later →
            </Link>
            <div className={styles.payNote}>
              No charge today · Pay $19.99 one-time only if you like your preview · 14-day unused
              refund
            </div>
          </article>
        </section>

        <section className={styles.policyGrid} aria-label="Guarantees">
          <div className={styles.policyCard}>
            <h3>
              <svg
                className={styles.policyIcon}
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9" />
                <path d="m5.6 5.6 12.8 12.8" />
              </svg>
              Zero recurring bills
            </h3>
            <p>
              One-time payment, zero subscriptions. Your card is charged once — there is no monthly
              plan to remember to cancel.
            </p>
          </div>

          <div className={styles.policyCard}>
            <h3>
              <svg
                className={styles.policyIcon}
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                aria-hidden="true"
              >
                <path d="M9 14 4 9l5-5" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" strokeLinecap="round" />
              </svg>
              14-day unused refund
            </h3>
            <p>
              Changed your mind before generating any HD designs? Request an automatic full refund
              in 1 click from Find My Order within 14 days.
            </p>
          </div>

          <div className={styles.policyCard}>
            <h3>
              <svg
                className={styles.policyIcon}
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                aria-hidden="true"
              >
                <rect x="4" y="11" width="16" height="10" rx="2" />
                <path d="M8 11V7a4 4 0 0 1 8 0v4" />
              </svg>
              Private &amp; auto-cleaned
            </h3>
            <p>
              Uploaded house photos have EXIF stripped, never train AI models, and delete permanently
              anytime with 1 click.
            </p>
          </div>
        </section>
      </main>

      <footer className={styles.siteFooter}>
        <div className={`${styles.container} ${styles.footerInner}`}>
          <div>
            © 2026 TrueYard · <a href="mailto:support@trueyardai.com">support@trueyardai.com</a>
          </div>
          <div className={styles.footerLinks}>
            <Link href="/privacy">Privacy Policy</Link>
            <Link href="/terms">Terms of Use</Link>
            <Link href="/refund">14-Day Refund Policy</Link>
            <Link href="/projects">Find My Order</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
