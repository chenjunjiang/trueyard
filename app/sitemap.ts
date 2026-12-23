import type { MetadataRoute } from "next";

const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://trueyardai.com").replace(/\/+$/, "");

/** 核心静态页面路径。 */
const STATIC_ROUTES: Array<{
  path: string;
  changeFrequency: MetadataRoute.Sitemap[number]["changeFrequency"];
  priority: number;
}> = [
  { path: "/", changeFrequency: "weekly", priority: 1.0 },
  { path: "/studio", changeFrequency: "weekly", priority: 0.9 },
  { path: "/pricing", changeFrequency: "weekly", priority: 0.9 },
  { path: "/projects", changeFrequency: "monthly", priority: 0.5 },
  { path: "/privacy", changeFrequency: "monthly", priority: 0.4 },
  { path: "/terms", changeFrequency: "monthly", priority: 0.4 },
  { path: "/refund", changeFrequency: "monthly", priority: 0.5 },
];

/** 10 个 USDA 气候带与竞品对比 SEO 落地页（与 app/[slug]/page.tsx 同步）。 */
const SEO_LANDING_SLUGS: string[] = [
  "backyard-design-zone-8b",
  "backyard-design-zone-4b",
  "front-yard-design-zone-7b",
  "patio-design-zone-9a",
  "garden-design-zone-6a",
  "backyard-design-zone-7a",
  "backyard-design-zone-9a",
  "front-yard-design-zone-8b",
  "trueyard-vs-neighborbrite",
  "trueyard-vs-yardflip",
];

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date();

  const staticEntries: MetadataRoute.Sitemap = STATIC_ROUTES.map((route) => ({
    url: `${siteUrl}${route.path}`,
    lastModified,
    changeFrequency: route.changeFrequency,
    priority: route.priority,
  }));

  const landingEntries: MetadataRoute.Sitemap = SEO_LANDING_SLUGS.map((slug) => ({
    url: `${siteUrl}/${slug}`,
    lastModified,
    changeFrequency: "monthly",
    priority: 0.8,
  }));

  return [...staticEntries, ...landingEntries];
}
