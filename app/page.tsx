import Link from "next/link";

/** T1 地基阶段占位首页，将在 T6 按 docs/sdd/trueyard/design/pages/index.html 完整落盘。 */
export default function HomePage() {
  return (
    <main className="container" style={{ paddingTop: "var(--space-12)", paddingBottom: "var(--space-16)" }}>
      <section className="surface-card" style={{ padding: "var(--space-8)" }}>
        <span className="zone-badge">1st preview free · House &amp; fence kept intact</span>
        <h1 className="display-heading" style={{ fontSize: "var(--text-2xl)", margin: "var(--space-4) 0 var(--space-3)" }}>
          TrueYard
        </h1>
        <p className="muted-text" style={{ margin: "0 0 var(--space-6)", maxWidth: 560 }}>
          Upload one photo of your yard and preview realistic landscape ideas tailored to your US ZIP code and USDA plant zone.
        </p>
        <Link href="/studio" className="primary-btn">
          Start Free Yard Preview
        </Link>
      </section>
    </main>
  );
}
