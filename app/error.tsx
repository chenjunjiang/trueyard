"use client";

import Link from "next/link";
import styles from "./status-page.module.css";

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className={styles.page}>
      <header className={styles.siteHeader}>
        <div className={styles.container}>
          <Link className={styles.brand} href="/">
            <span className={styles.brandMark} />
            TrueYard
          </Link>
        </div>
      </header>
      <main className={styles.main}>
        <section className={styles.card}>
          <span className={`${styles.badge} ${styles.badgeDanger}`}>Something went wrong</span>
          <h1 className={styles.title}>We hit a temporary snag</h1>
          <p className={styles.desc}>
            Your design allowance and saved yard photos are safe. Tap retry below or return to the homepage.
          </p>
          <div className={styles.actions}>
            <button type="button" onClick={reset} className="primary-btn">
              Try Again
            </button>
            <Link href="/" className="secondary-btn">
              Back to Home
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
