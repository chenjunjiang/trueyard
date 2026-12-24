import type { Metadata } from "next";
import Link from "next/link";
import styles from "../legal.module.css";

export const metadata: Metadata = {
  title: "14-Day Refund Policy — TrueYard",
  description:
    "TrueYard 14-day instant refund policy for unused one-time packs (0 HD designs generated), plus automatic design allowance protection on failed renders and free alignment re-renders.",
  alternates: {
    canonical: "/refund",
  },
};

export default function RefundPage() {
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
            <Link href="/terms">Terms</Link>
            <Link className={styles.activeNav} href="/refund">
              Refunds
            </Link>
            <Link href="/projects">My Projects</Link>
          </nav>
        </div>
      </header>

      <main className={styles.container}>
        <article className={styles.article}>
          <h1>14-Day Unused Refund Policy</h1>
          <div className={styles.updated}>
            Last updated: December 23, 2026 · Contact:{" "}
            <a href="mailto:support@trueyardai.com">support@trueyardai.com</a>
          </div>

          <section className={styles.section}>
            <h2>1. Automatic 1-Click Full Refund (Unused Packs)</h2>
            <ul>
              <li>
                <strong>14-day, 0-usage guarantee:</strong> If you purchased a Starter Pack ($9.99)
                or Complete Yard Pack ($19.99) and have generated <strong>0 HD designs</strong>{" "}
                (your full pack allowance remains unused), you are eligible for an automatic full
                refund within <strong>14 calendar days</strong> of purchase.
              </li>
              <li>
                <strong>Self-service instant refund:</strong> Visit{" "}
                <Link href="/projects">/projects</Link>, verify your email with a 6-digit code, and
                click <strong>1-Click 14-Day Unused Refund</strong>. Your unused pack is immediately
                frozen and the full amount is refunded back to your original payment method.
              </li>
            </ul>
          </section>

          <section className={styles.section}>
            <h2>2. Partially Used Packs &amp; Quality Protections</h2>
            <ul>
              <li>
                <strong>Once HD designs are generated:</strong> Because GPU rendering costs are
                incurred immediately upon generation, partially used packs are non-refundable once
                an HD design has been unlocked or rendered.
              </li>
              <li>
                <strong>Failed renders never cost you:</strong> If an upstream image render times
                out or fails, our system automatically retries once and refunds your design
                allowance if it still fails.
              </li>
              <li>
                <strong>Free alignment re-render:</strong> If your house walls, windows, or fence
                noticeably shift on a paid design, you can trigger 1 free alignment re-render per
                photo directly on the result page without using an extra HD design.
              </li>
            </ul>
          </section>

          <section className={styles.section}>
            <h2>3. Billing Support</h2>
            <p>
              Every TrueYard pack is a one-time payment with zero recurring subscriptions. If you
              believe you were charged in error or need help with a receipt, email{" "}
              <a href="mailto:support@trueyardai.com">support@trueyardai.com</a> with your order
              number.
            </p>
          </section>
        </article>
      </main>
    </div>
  );
}
