import type { Metadata } from "next";
import Link from "next/link";
import styles from "../legal.module.css";

export const metadata: Metadata = {
  title: "Terms of Use & Visual Inspiration Disclaimer — TrueYard",
  description:
    "TrueYard terms of use: visual inspiration and USDA plant reference disclaimer (not a construction blueprint), one-time HD Design Allowance terms, and acceptable use.",
  alternates: {
    canonical: "/terms",
  },
};

export default function TermsPage() {
  return (
    <div className={styles.page}>
      <header className={styles.siteHeader}>
        <div className={`${styles.container} ${styles.headerInner}`}>
          <Link className={styles.brand} href="/">
            <span className={styles.brandMark} />
            TrueYard
          </Link>
          <nav className={styles.navLinks} aria-label="Legal navigation">
            <Link href="/privacy">Privacy</Link>
            <Link className={styles.activeNav} href="/terms">
              Terms
            </Link>
            <Link href="/refund">Refunds</Link>
            <Link href="/projects">My Projects</Link>
          </nav>
        </div>
      </header>

      <main className={styles.container}>
        <article className={styles.article}>
          <h1>Terms of Use &amp; Disclaimer</h1>
          <div className={styles.updated}>
            Last updated: December 23, 2026 · Contact:{" "}
            <a href="mailto:support@trueyardai.com">support@trueyardai.com</a>
          </div>

          <section className={styles.section}>
            <h2>1. Visual Inspiration Only (Not a Construction Blueprint)</h2>
            <ul>
              <li>
                <strong>No engineering or architectural plans:</strong> TrueYard generates AI
                visual concepts and code-filtered USDA Hardiness Zone plant reference lists. Outputs
                are strictly for homeowner inspiration and nursery planning — they are{" "}
                <strong>not</strong> licensed landscape construction drawings, structural
                engineering plans, grading or drainage plans, HOA permit submittals, or contractor
                cost quotes.
              </li>
              <li>
                <strong>Local verification required:</strong> Before digging, installing hardscape,
                or planting near property lines or utilities, verify local HOA covenants, municipal
                setbacks, underground utilities (811), and drainage requirements with a qualified
                local professional.
              </li>
            </ul>
          </section>

          <section className={styles.section}>
            <h2>2. One-Time Packs &amp; HD Design Allowance</h2>
            <ul>
              <li>
                <strong>Zero subscriptions:</strong> Starter Pack ($9.99 · 15 HD designs) and
                Complete Yard Pack ($19.99 · 40 HD designs + 4-Style Compare + USDA Plant List PDF)
                are strictly one-time purchases and never auto-renew.
              </li>
              <li>
                <strong>180-day service window:</strong> Each pack grants a non-transferable HD
                Design Allowance valid for <strong>180 days</strong> from purchase. Allowances are
                prepaid service credits, not stored cash balances.
              </li>
            </ul>
          </section>

          <section className={styles.section}>
            <h2>3. Photo Ownership &amp; Acceptable Use</h2>
            <ul>
              <li>
                You retain ownership of your uploaded yard photos and receive a personal,
                non-exclusive right to download, print, and share your generated TrueYard designs
                with contractors, nurseries, or family members.
              </li>
              <li>
                You agree to upload only photos of properties you own or are authorized to redesign,
                and not to abuse free preview limits using automated scripts or disposable emails.
              </li>
            </ul>
          </section>
        </article>
      </main>
    </div>
  );
}
