import Link from "next/link";
import styles from "./status-page.module.css";

export default function NotFound() {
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
          <span className={styles.badge}>404 · Page Not Found</span>
          <h1 className={styles.title}>We couldn&apos;t find that yard page</h1>
          <p className={styles.desc}>
            The link may have expired or been deleted for homeowner privacy. You can upload a new yard photo or recover your saved designs anytime.
          </p>
          <div className={styles.actions}>
            <Link href="/studio" className="primary-btn">
              Start Free Preview
            </Link>
            <Link href="/" className="secondary-btn">
              Back to Home
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
