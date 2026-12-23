import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BeforeAfterSlider } from "@/components/BeforeAfterSlider";
import {
  filterPlantsForZone,
  getTempRangeFForZone,
  type PlantItem,
  type UsdaZone,
} from "@/lib/usda/filter";
import styles from "./seo.module.css";

interface ZoneSeoConfig {
  kind: "zone";
  slug: string;
  zone: UsdaZone;
  spaceType: "backyard" | "front_yard" | "patio" | "garden";
  spaceLabel: string;
  climateAngle: string;
  cities: string;
  beforeSample: string;
  afterSample: string;
  title: string;
  description: string;
  faqs: Array<{ q: string; a: string }>;
}

interface ComparisonSeoConfig {
  kind: "comparison";
  slug: string;
  competitorName: string;
  title: string;
  description: string;
  heroTitle: string;
  heroLead: string;
  beforeSample: string;
  afterSample: string;
  rows: Array<{ feature: string; trueyard: string; competitor: string }>;
  faqs: Array<{ q: string; a: string }>;
}

type SeoPageConfig = ZoneSeoConfig | ComparisonSeoConfig;

const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://www.trueyard.app").replace(/\/+$/, "");

const ZONE_PAGES: ZoneSeoConfig[] = [
  {
    kind: "zone",
    slug: "backyard-design-zone-8b",
    zone: "8b",
    spaceType: "backyard",
    spaceLabel: "Backyard",
    climateAngle: "Heat-Tolerant & Low-Maintenance Ideas",
    cities: "Austin, Dallas, Charleston, and coastal Pacific Northwest",
    beforeSample: "/samples/sample-fence-before.jpg",
    afterSample: "/samples/sample-fence-after.jpg",
    title: "AI Backyard Design for USDA Zone 8b — Heat-Tolerant Ideas | TrueYard",
    description:
      "Preview realistic USDA Zone 8b backyard landscaping ideas on your own yard photo while keeping your house and fence intact. Includes code-filtered Zone 8b plants and one-time pricing.",
    faqs: [
      {
        q: "What plants survive summer heat in a USDA Zone 8b backyard?",
        a: "Zone 8b winters dip to 15°F–20°F while summers bring intense sun. TrueYard filters hardy, low-water performers like Texas Sage, Gulf Muhly Grass, Red Yucca, and Autumn Sage deterministically in code.",
      },
      {
        q: "Will TrueYard alter my existing house siding or wood fence?",
        a: "No. TrueYard is built to keep your house, windows, roofline, and fence intact while redesigning planting beds, pathways, and lawn areas.",
      },
      {
        q: "Do I need a monthly subscription to preview my Zone 8b backyard?",
        a: "Never. Every homeowner gets 1 free watermarked preview first, followed by optional one-time packs ($9.99 or $19.99) with zero recurring bills.",
      },
    ],
  },
  {
    kind: "zone",
    slug: "backyard-design-zone-4b",
    zone: "4b",
    spaceType: "backyard",
    spaceLabel: "Backyard",
    climateAngle: "Cold-Hardy & Four-Season Ideas",
    cities: "Minneapolis, St. Paul, Madison, and northern New England",
    beforeSample: "/samples/sample-fence-before.jpg",
    afterSample: "/samples/sample-fence-after.jpg",
    title: "AI Backyard Design for USDA Zone 4b — Cold-Hardy Ideas | TrueYard",
    description:
      "Design a cold-hardy USDA Zone 4b backyard using your own yard photo with house and fence preserved. Code-filtered Zone 4b shrubs and perennials — zero tropical hallucinations.",
    faqs: [
      {
        q: "How does TrueYard avoid recommending tropical plants for Zone 4b?",
        a: "Every plant list is filtered deterministically in code against USDA 2023 Hardiness Zone boundaries (-25°F to -20°F for Zone 4b), excluding frost-tender species.",
      },
      {
        q: "Can I compare multiple backyard styles on my Minnesota or Wisconsin home?",
        a: "Yes. The one-time Complete Yard Pack ($19.99) includes 40 HD designs, a 4-Style Side-by-Side Comparison Board, and a printable 1-page USDA Zone 4b Plant Reference PDF.",
      },
    ],
  },
  {
    kind: "zone",
    slug: "front-yard-design-zone-7b",
    zone: "7b",
    spaceType: "front_yard",
    spaceLabel: "Front Yard",
    climateAngle: "Curb Appeal & Foundation Planting Ideas",
    cities: "Charlotte, Raleigh, Atlanta, and northern Virginia",
    beforeSample: "/samples/sample-brick-before.jpg",
    afterSample: "/samples/sample-brick-after.jpg",
    title: "AI Front Yard Design for USDA Zone 7b — Curb Appeal Ideas | TrueYard",
    description:
      "Upload one front yard photo to preview USDA Zone 7b curb appeal upgrades that keep your brick facade, porch, and driveway intact. Free 1st preview, one-time packs.",
    faqs: [
      {
        q: "Does TrueYard keep my brick home and walkway layout accurate?",
        a: "Yes. TrueYard preserves your existing house facade, windows, porch columns, and driveway while refreshing foundation beds and border plantings.",
      },
      {
        q: "Which foundation shrubs work well in USDA Zone 7b front yards?",
        a: "Zone 7b (5°F–10°F winter minimum) supports reliable four-season shrubs and native perennials filtered below for full sun or part shade.",
      },
    ],
  },
  {
    kind: "zone",
    slug: "patio-design-zone-9a",
    zone: "9a",
    spaceType: "patio",
    spaceLabel: "Patio",
    climateAngle: "Drought-Smart & Outdoor Living Ideas",
    cities: "Houston, Orlando, Tucson, and inland Southern California",
    beforeSample: "/samples/sample-garden-before.jpg",
    afterSample: "/samples/sample-garden-after.jpg",
    title: "AI Patio Design for USDA Zone 9a — Drought-Smart Ideas | TrueYard",
    description:
      "Visualize USDA Zone 9a patio and border upgrades on your real backyard photo. Keeps walls and fencing untouched, with code-verified Zone 9a plants and one-time pricing.",
    faqs: [
      {
        q: "Can I toggle low-maintenance hardscape for a Zone 9a patio?",
        a: "Yes. TrueYard Studio includes a Low-Maintenance Hardscape preference that prioritizes decomposed granite, pavers, and drought-tolerant border plants.",
      },
      {
        q: "Are contractor dollar estimates included in the patio PDF?",
        a: "No. TrueYard provides visual concepts and nursery plant lists only — never invented contractor quotes or construction blueprints.",
      },
    ],
  },
  {
    kind: "zone",
    slug: "garden-design-zone-6a",
    zone: "6a",
    spaceType: "garden",
    spaceLabel: "Garden",
    climateAngle: "Four-Season Perennial & Pollinator Ideas",
    cities: "Columbus, Denver, Kansas City, and southern Michigan",
    beforeSample: "/samples/sample-garden-before.jpg",
    afterSample: "/samples/sample-garden-after.jpg",
    title: "AI Garden Design for USDA Zone 6a — Hardy Perennial Ideas | TrueYard",
    description:
      "Preview realistic USDA Zone 6a garden beds on your own yard photo with house and fence preserved. Includes code-filtered Zone 6a perennials and printable nursery PDF.",
    faqs: [
      {
        q: "What minimum winter temperature does USDA Zone 6a cover?",
        a: "USDA Zone 6a covers average annual extreme minimum temperatures from -10°F to -5°F. All plants shown below are verified hardy for Zone 6a.",
      },
      {
        q: "Can I print the plant list to take to my local nursery?",
        a: "Yes. The Complete Yard Pack ($19.99 one-time) generates a clean 1-page PDF with common names, Latin botanical names, sun needs, and mature height/spread.",
      },
    ],
  },
  {
    kind: "zone",
    slug: "backyard-design-zone-7a",
    zone: "7a",
    spaceType: "backyard",
    spaceLabel: "Backyard",
    climateAngle: "Balanced Four-Season Backyard Ideas",
    cities: "Nashville, Richmond, Oklahoma City, and Philadelphia suburbs",
    beforeSample: "/samples/sample-fence-before.jpg",
    afterSample: "/samples/sample-fence-after.jpg",
    title: "AI Backyard Design for USDA Zone 7a — Four-Season Ideas | TrueYard",
    description:
      "Upload one backyard photo to explore USDA Zone 7a landscaping ideas that keep your house and fence intact. Free 1st preview and one-time packs with zero subscriptions.",
    faqs: [
      {
        q: "How accurate is ZIP-to-Zone matching for Zone 7a?",
        a: "TrueYard maps your 5-digit US ZIP code against the 2023 USDA Plant Hardiness dataset and filters adapted shrubs, grasses, and perennials deterministically.",
      },
    ],
  },
  {
    kind: "zone",
    slug: "backyard-design-zone-9a",
    zone: "9a",
    spaceType: "backyard",
    spaceLabel: "Backyard",
    climateAngle: "Warm-Climate & Low-Water Backyard Ideas",
    cities: "Houston, San Antonio, Jacksonville, and Sacramento",
    beforeSample: "/samples/sample-fence-before.jpg",
    afterSample: "/samples/sample-fence-after.jpg",
    title: "AI Backyard Design for USDA Zone 9a — Warm-Climate Ideas | TrueYard",
    description:
      "Preview warm-climate USDA Zone 9a backyard upgrades on your own yard photo while preserving your house and fence. One-time packs, zero subscriptions.",
    faqs: [
      {
        q: "Are my uploaded backyard photos ever used to train AI models?",
        a: "No. EXIF GPS data is stripped on upload, photos never train foundation models, and you can permanently delete all photos in 1 click at /projects.",
      },
    ],
  },
  {
    kind: "zone",
    slug: "front-yard-design-zone-8b",
    zone: "8b",
    spaceType: "front_yard",
    spaceLabel: "Front Yard",
    climateAngle: "Low-Water Curb Appeal Ideas",
    cities: "Austin, Fort Worth, Savannah, and Portland",
    beforeSample: "/samples/sample-brick-before.jpg",
    afterSample: "/samples/sample-brick-after.jpg",
    title: "AI Front Yard Design for USDA Zone 8b — Curb Appeal Ideas | TrueYard",
    description:
      "Refresh your USDA Zone 8b front yard while keeping your brick facade, roofline, and driveway intact. Free 1st preview with code-filtered Zone 8b plants.",
    faqs: [
      {
        q: "What happens if my house or fence shifts in a paid render?",
        a: "Every paid design includes 1 free alignment re-render per photo directly on the result page without using an extra HD design.",
      },
    ],
  },
];

const COMPARISON_PAGES: ComparisonSeoConfig[] = [
  {
    kind: "comparison",
    slug: "trueyard-vs-neighborbrite",
    competitorName: "NeighborBrite",
    title: "TrueYard vs NeighborBrite — Structure Lock, USDA Zones & One-Time Pricing",
    description:
      "Compare TrueYard and NeighborBrite for US homeowners: keeping your house and fence intact, 5-digit ZIP USDA plant lists, one-time packs vs subscriptions, and photo privacy.",
    heroTitle: "TrueYard vs NeighborBrite for US Homeowners",
    heroLead:
      "Compare structure preservation, USDA Hardiness Zone plant filtering, one-time pricing with zero subscriptions, and homeowner photo privacy before you redesign your yard.",
    beforeSample: "/samples/sample-fence-before.jpg",
    afterSample: "/samples/sample-fence-after.jpg",
    rows: [
      {
        feature: "Pricing Model",
        trueyard: "One-time packs ($9.99 / $19.99) · Zero subscriptions · 14-day unused refund",
        competitor: "Tiered plans & recurring subscriptions for full HD / commercial features",
      },
      {
        feature: "House & Fence Preservation",
        trueyard: "Built for real US homes — keeps siding, windows, rooflines & fences intact + 1 free re-render if drift occurs",
        competitor: "General image-to-image redesigns can occasionally alter rooflines or fence lines",
      },
      {
        feature: "USDA Plant Zone Filtering",
        trueyard: "5-digit US ZIP → 2023 USDA Zone (3a–11b) code-filtered plant guide + printable 1-page nursery PDF",
        competitor: "Visual inspiration focus without deterministic ZIP-code USDA plant table PDF",
      },
      {
        feature: "Homeowner Photo Privacy",
        trueyard: "EXIF GPS stripped, zero AI model training, 7-day / 180-day auto-cleanup & 1-click DELETE erasure",
        competitor: "Standard cloud account retention",
      },
    ],
    faqs: [
      {
        q: "Why do homeowners switch from subscription yard apps to TrueYard?",
        a: "Most homeowners redesign their yard once every few years, not every month. TrueYard lets you test 1 free preview first, then pay once ($9.99 or $19.99) with zero recurring bills.",
      },
      {
        q: "Does TrueYard include a printable plant list for my local nursery?",
        a: "Yes. The Complete Yard Pack ($19.99 one-time) includes a 1-page PDF with code-verified USDA plants for your ZIP code, complete with Latin names, sun needs, and mature dimensions.",
      },
    ],
  },
  {
    kind: "comparison",
    slug: "trueyard-vs-yardflip",
    competitorName: "Yardflip",
    title: "TrueYard vs Yardflip — One-Time Packs, USDA Plant Lists & Privacy",
    description:
      "Honest comparison of TrueYard vs Yardflip for backyard and front yard redesigns: house & fence accuracy, USDA Zone plant guides, one-time payment, and 14-day unused refunds.",
    heroTitle: "TrueYard vs Yardflip for Realistic Yard Upgrades",
    heroLead:
      "See how TrueYard compares on keeping your real house intact, matching plants to your 5-digit US ZIP code, and avoiding monthly subscription lock-in.",
    beforeSample: "/samples/sample-brick-before.jpg",
    afterSample: "/samples/sample-brick-after.jpg",
    rows: [
      {
        feature: "Free First Try",
        trueyard: "1 free watermarked preview on your own yard photo before paying anything",
        competitor: "Limited trials or upfront subscription/credit purchase required for HD exports",
      },
      {
        feature: "Billing & Refunds",
        trueyard: "Strictly one-time ($9.99 / $19.99) · Zero subscriptions · 1-click 14-day refund if 0 HD designs used",
        competitor: "Recurring or credit-pack billing without self-service 1-click unused refund",
      },
      {
        feature: "Climate-Matched Plants",
        trueyard: "Deterministic USDA 2023 Zone filter (3a–11b) + 1-page nursery PDF with Latin names",
        competitor: "Visual concept generation without code-enforced USDA hardiness filtering",
      },
      {
        feature: "Privacy & EXIF Protection",
        trueyard: "Automatic EXIF GPS stripping, zero model training, and instant DELETE erasure at /projects",
        competitor: "Standard hosted image storage",
      },
    ],
    faqs: [
      {
        q: "Can I compare 4 different yard styles side by side in TrueYard?",
        a: "Yes. With the Complete Yard Pack ($19.99 one-time), you can generate a 4-Style Side-by-Side Comparison Board on your own yard photo.",
      },
      {
        q: "Are TrueYard renders construction blueprints?",
        a: "No. TrueYard outputs realistic visual inspiration and USDA nursery plant references — always confirm setbacks, HOA rules, and drainage locally before construction.",
      },
    ],
  },
];

const ALL_SEO_PAGES: SeoPageConfig[] = [...ZONE_PAGES, ...COMPARISON_PAGES];
const PAGE_MAP = new Map<string, SeoPageConfig>(ALL_SEO_PAGES.map((p) => [p.slug, p]));

export function generateStaticParams(): Array<{ slug: string }> {
  return ALL_SEO_PAGES.map((page) => ({ slug: page.slug }));
}

export async function generateMetadata(context: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await context.params;
  const page = PAGE_MAP.get(slug);
  if (!page) {
    return {
      title: "Page Not Found — TrueYard",
    };
  }

  return {
    title: page.title,
    description: page.description,
    alternates: {
      canonical: `${siteUrl}/${page.slug}`,
    },
    openGraph: {
      title: page.title,
      description: page.description,
      url: `${siteUrl}/${page.slug}`,
      type: "article",
    },
  };
}

function formatSun(sun: PlantItem["sun"]): string {
  if (sun === "full_sun") return "Full Sun";
  if (sun === "part_shade") return "Part Shade";
  return "Shade";
}

function stripDollarSigns(text: string): string {
  return text.replace(/\$/g, "");
}

export default async function SeoLandingPage(context: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await context.params;
  const config = PAGE_MAP.get(slug);
  if (!config) {
    notFound();
  }

  const softwareJsonLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "TrueYard",
    applicationCategory: "DesignApplication",
    operatingSystem: "Web",
    url: `${siteUrl}/${config.slug}`,
    description: config.description,
    offers: [
      {
        "@type": "Offer",
        name: "Free 1st Preview",
        price: "0",
        priceCurrency: "USD",
      },
      {
        "@type": "Offer",
        name: "Starter Pack (15 HD Designs)",
        price: "9.99",
        priceCurrency: "USD",
      },
      {
        "@type": "Offer",
        name: "Complete Yard Pack (40 HD Designs + USDA Plant Guide PDF)",
        price: "19.99",
        priceCurrency: "USD",
      },
    ],
  };

  const faqJsonLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: config.faqs.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.a,
      },
    })),
  };

  if (config.kind === "comparison") {
    return (
      <div className={styles.page}>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(softwareJsonLd) }}
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }}
        />

        <header className={styles.siteHeader}>
          <div className={`${styles.container} ${styles.headerInner}`}>
            <Link className={styles.brand} href="/">
              <span className={styles.brandMark} />
              TrueYard
            </Link>
            <nav className={styles.headerNav} aria-label="Primary">
              <Link href="/studio">Try Free Preview</Link>
              <Link href="/pricing">Pricing</Link>
              <Link href="/projects">Find My Order</Link>
            </nav>
          </div>
        </header>

        <main className={styles.container}>
          <div className={styles.breadcrumb}>
            <Link href="/">Home</Link> / Comparisons / TrueYard vs {config.competitorName}
          </div>

          <section className={styles.seoHero}>
            <div>
              <span className={styles.zonePill}>Homeowner Comparison · 2026</span>
              <h1>{config.heroTitle}</h1>
              <p className={styles.lead}>{config.heroLead}</p>
              <div className={styles.uploadStrip}>
                <Link className={styles.primaryBtn} href="/studio">
                  Try 1 Free Preview on Your Own Yard Photo →
                </Link>
                <span className={styles.stripNote}>
                  House &amp; fence kept intact · One-time $9.99 / $19.99 · Zero subscriptions
                </span>
              </div>
            </div>

            <div className={styles.heroImg}>
              <BeforeAfterSlider
                beforeSrc={config.beforeSample}
                afterSrc={config.afterSample}
                beforeLabel="Before · Real Photo"
                afterLabel="After · House & Fence Intact"
                autoSweep
              />
            </div>
          </section>

          <section className={styles.section}>
            <h2>Side-by-Side Feature Comparison</h2>
            <p className={styles.sectionLead}>
              Built specifically for US single-family homeowners who want realistic yard concepts
              matched to their local USDA zone without recurring subscriptions.
            </p>
            <div className={styles.compareTableWrap}>
              <table className={styles.compareTable}>
                <thead>
                  <tr>
                    <th>What Matters to Homeowners</th>
                    <th>TrueYard</th>
                    <th>{config.competitorName}</th>
                  </tr>
                </thead>
                <tbody>
                  {config.rows.map((row) => (
                    <tr key={row.feature}>
                      <td>
                        <strong>{row.feature}</strong>
                      </td>
                      <td className={styles.trueyardCol}>{row.trueyard}</td>
                      <td>{row.competitor}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className={styles.section}>
            <h2>Frequently Asked Questions</h2>
            <div className={styles.faqList}>
              {config.faqs.map((faq) => (
                <div className={styles.faqItem} key={faq.q}>
                  <h3>{faq.q}</h3>
                  <p>{faq.a}</p>
                </div>
              ))}
            </div>

            <div className={styles.internalLinks} aria-label="Explore TrueYard">
              <Link className={styles.linkChip} href="/backyard-design-zone-8b">
                Backyard Design · Zone 8b
              </Link>
              <Link className={styles.linkChip} href="/backyard-design-zone-4b">
                Backyard Design · Zone 4b
              </Link>
              <Link className={styles.linkChip} href="/front-yard-design-zone-7b">
                Front Yard Design · Zone 7b
              </Link>
              <Link className={styles.linkChip} href="/pricing">
                One-Time Pricing ($9.99 / $19.99)
              </Link>
            </div>
          </section>
        </main>

        <footer className={styles.siteFooter}>
          <div className={`${styles.container} ${styles.footerInner}`}>
            <div>© 2026 TrueYard · Visual inspiration &amp; USDA plant reference only</div>
            <div className={styles.footerLinks}>
              <Link href="/privacy">Privacy</Link>
              <Link href="/terms">Terms</Link>
              <Link href="/refund">14-Day Refund</Link>
              <Link href="/pricing">Pricing</Link>
            </div>
          </div>
        </footer>
      </div>
    );
  }

  // USDA 气候带与空间落地页
  const tempRange = getTempRangeFForZone(config.zone);
  const plants = filterPlantsForZone({
    usdaZone: config.zone,
    spaceType: config.spaceType,
    lowMaintenance: true,
    limit: 6,
  });

  return (
    <div className={styles.page}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(softwareJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }}
      />

      <header className={styles.siteHeader}>
        <div className={`${styles.container} ${styles.headerInner}`}>
          <Link className={styles.brand} href="/">
            <span className={styles.brandMark} />
            TrueYard
          </Link>
          <nav className={styles.headerNav} aria-label="Primary">
            <Link href="/studio">Try Free Preview</Link>
            <Link href="/pricing">Pricing</Link>
            <Link href="/projects">Find My Order</Link>
          </nav>
        </div>
      </header>

      <main className={styles.container}>
        <div className={styles.breadcrumb}>
          <Link href="/">Home</Link> / {config.spaceLabel} Design / USDA Zone {config.zone}
        </div>

        <section className={styles.seoHero}>
          <div>
            <span className={styles.zonePill}>
              USDA Hardiness Zone {config.zone} · {tempRange} min
            </span>
            <h1>
              AI {config.spaceLabel} Design for USDA Zone {config.zone} — {config.climateAngle}
            </h1>
            <p className={styles.lead}>
              Preview realistic {config.spaceLabel.toLowerCase()} upgrades for {config.cities} yards
              — keeping your existing house, windows, and fence intact.
            </p>
            <div className={styles.uploadStrip}>
              <Link
                className={styles.primaryBtn}
                href={`/studio?zone=${encodeURIComponent(config.zone)}&space=${encodeURIComponent(
                  config.spaceType
                )}`}
              >
                Upload 1 Zone {config.zone} {config.spaceLabel} Photo — Free Preview
              </Link>
              <span className={styles.stripNote}>
                Pre-set to {config.spaceLabel} · Zone {config.zone} · One-time packs · Zero
                subscriptions
              </span>
            </div>
          </div>

          <div className={styles.heroImg}>
            <BeforeAfterSlider
              beforeSrc={config.beforeSample}
              afterSrc={config.afterSample}
              beforeLabel="Before · Real Photo"
              afterLabel={`After · Zone ${config.zone}`}
              autoSweep
            />
          </div>
        </section>

        <section className={styles.section}>
          <h2>
            Adapted, Low-Maintenance Plants for USDA Zone {config.zone} {config.spaceLabel}s
          </h2>
          <p className={styles.sectionLead}>
            Filtered deterministically from 2023 USDA Hardiness Zone {config.zone} ({tempRange}{" "}
            minimum winter temperature) plant data for hardiness, mature scale, and realistic care.
          </p>

          <div className={styles.plantGrid}>
            {plants.map((plant) => (
              <article className={styles.plantBox} key={plant.id}>
                <strong>{stripDollarSigns(plant.commonName)}</strong>
                <em>{stripDollarSigns(plant.scientificName)}</em>
                <div className={styles.plantMetaRow}>
                  <span className={styles.metaTag}>{formatSun(plant.sun)}</span>
                  <span className={styles.metaTag}>H: {plant.matureHeightFt} ft</span>
                  <span className={styles.metaTag}>W: {plant.matureSpreadFt} ft</span>
                  {plant.droughtTolerant ? (
                    <span className={styles.metaTag}>Drought Tolerant</span>
                  ) : null}
                </div>
                <p>{stripDollarSigns(plant.note)}</p>
              </article>
            ))}
          </div>

          <p className={styles.disclaimerNote}>
            Nursery reference only — no contractor cost estimates or construction drawings are
            included. Always verify local HOA rules, setbacks, and soil drainage before planting.
          </p>
        </section>

        <section className={styles.section}>
          <h2>Zone {config.zone} Homeowner FAQ</h2>
          <div className={styles.faqList}>
            {config.faqs.map((faq) => (
              <div className={styles.faqItem} key={faq.q}>
                <h3>{faq.q}</h3>
                <p>{faq.a}</p>
              </div>
            ))}
          </div>

          <div className={styles.internalLinks} aria-label="Related yard guides">
            {ZONE_PAGES.filter((p) => p.slug !== config.slug)
              .slice(0, 5)
              .map((related) => (
                <Link className={styles.linkChip} href={`/${related.slug}`} key={related.slug}>
                  {related.spaceLabel} Design · Zone {related.zone}
                </Link>
              ))}
            <Link className={styles.linkChip} href="/trueyard-vs-neighborbrite">
              TrueYard vs NeighborBrite
            </Link>
            <Link className={styles.linkChip} href="/trueyard-vs-yardflip">
              TrueYard vs Yardflip
            </Link>
            <Link className={styles.linkChip} href="/pricing">
              One-Time Pricing
            </Link>
          </div>
        </section>
      </main>

      <footer className={styles.siteFooter}>
        <div className={`${styles.container} ${styles.footerInner}`}>
          <div>© 2026 TrueYard · Visual inspiration &amp; USDA plant reference only</div>
          <div className={styles.footerLinks}>
            <Link href="/privacy">Privacy</Link>
            <Link href="/terms">Terms</Link>
            <Link href="/refund">14-Day Refund</Link>
            <Link href="/projects">Find My Order</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
