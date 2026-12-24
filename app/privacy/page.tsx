import type { Metadata } from "next";
import Link from "next/link";
import styles from "../legal.module.css";

export const metadata: Metadata = {
  title: "Privacy Policy & Homeowner Photo Protection — TrueYard",
  description:
    "How TrueYard protects your house photos: EXIF GPS stripping, zero AI model training with BytePlus/Gemini processors, 7-day/180-day auto-cleanup, and 1-click CCPA deletion.",
  alternates: {
    canonical: "/privacy",
  },
};

export default function PrivacyPage() {
  return (
    <div className={styles.page}>
      <header className={styles.siteHeader}>
        <div className={`${styles.container} ${styles.headerInner}`}>
          <Link className={styles.brand} href="/">
            <span className={styles.brandMark} />
            TrueYard
          </Link>
          <nav className={styles.navLinks} aria-label="Legal navigation">
            <Link className={styles.activeNav} href="/privacy">
              Privacy
            </Link>
            <Link href="/terms">Terms</Link>
            <Link href="/refund">Refunds</Link>
            <Link href="/projects">My Projects</Link>
          </nav>
        </div>
      </header>

      <main className={styles.container}>
        <article className={styles.article}>
          <h1>Privacy Policy &amp; Photo Protection</h1>
          <div className={styles.updated}>
            Last updated: December 23, 2026 · Contact:{" "}
            <a href="mailto:support@trueyardai.com">support@trueyardai.com</a>
          </div>

          <section className={styles.section}>
            <h2>1. EXIF &amp; GPS Location Stripping</h2>
            <ul>
              <li>
                <strong>Automatic metadata removal:</strong> Every uploaded yard photo is processed
                server-side to strip EXIF metadata — including GPS coordinates, camera serial
                numbers, and device timestamps — before image generation and storage.
              </li>
              <li>
                <strong>Private object storage:</strong> Uploaded photos and generated designs are
                stored in private Cloudflare R2 buckets and accessed only via short-lived (15-minute)
                owner-verified signed URLs.
              </li>
              <li>
                <strong>Session replay protection:</strong> Uploaded homeowner photos and comparison
                sliders are masked from analytics session replay tools.
              </li>
            </ul>
          </section>

          <section className={styles.section}>
            <h2>2. Visual AI Processors &amp; Zero Model Training</h2>
            <ul>
              <li>
                <strong>No AI model training:</strong> Your uploaded house and yard photos are
                transmitted strictly to generate your requested preview through our commercial visual
                processing providers (BytePlus Seedream and Google Gemini API) under API terms that
                prohibit using customer inputs or outputs for foundation model training.
              </li>
              <li>
                <strong>Opt-in showcase only:</strong> We never display your before/after photos
                publicly on our website or marketing pages unless you explicitly opt in.
              </li>
            </ul>
          </section>

          <section className={styles.section}>
            <h2>3. Retention &amp; Automatic Cleanup (7 Days / 180 Days)</h2>
            <ul>
              <li>
                <strong>Free previews (7 days):</strong> Free preview source photos and watermarked
                outputs automatically delete from storage <strong>7 days</strong> after creation.
              </li>
              <li>
                <strong>Paid projects (180 days):</strong> Paid source photos, 2K HD designs, and
                generated USDA Plant Reference PDFs stay downloadable for <strong>180 days</strong>{" "}
                from purchase so re-renders and downloads remain available, after which they are
                automatically deleted.
              </li>
            </ul>
          </section>

          <section className={styles.section}>
            <h2>4. CCPA / GDPR One-Click Permanent Deletion</h2>
            <ul>
              <li>
                <strong>Instant self-service erasure:</strong> You can permanently delete all
                uploaded yard photos and generated designs anytime at{" "}
                <Link href="/projects">/projects</Link> by typing <code>DELETE</code> to confirm.
              </li>
              <li>
                <strong>Tax &amp; accounting records:</strong> When you delete your photos and
                account, all R2 image files and design records are removed immediately; anonymized
                payment/tax invoice records are retained solely as required by applicable tax law.
              </li>
            </ul>
          </section>
        </article>
      </main>
    </div>
  );
}
