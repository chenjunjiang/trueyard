export const dynamic = "force-static";

const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://www.trueyard.app").replace(/\/+$/, "");

const LLMS_TXT_BODY = `# TrueYard

> AI landscape design for US single-family homeowners that keeps your house, windows, and fence intact — matched to your 5-digit US ZIP code and USDA Hardiness Zone. One-time payment, zero subscriptions.

## Positioning
- Product: TrueYard (${siteUrl})
- Audience: US homeowners planning backyard, front yard, patio, or garden upgrades.
- Core differentiation:
  1. Structure preservation ("House & fence kept intact"): preserves existing siding, windows, rooflines, driveways, and fencing instead of hallucinating a different house.
  2. Code-filtered USDA Hardiness Zone plant lists: converts 5-digit US ZIP codes to 2023 USDA Zones (3a–11b) and filters 150+ adapted landscape plants deterministically in code (no tropical plants in Zone 4b; no invented dollar contractor quotes).
  3. One-time packs with zero subscriptions: homeowners try 1 free watermarked preview first, then pay once only if they love it.

## Pricing (USD, One-Time Payment, Zero Subscriptions)
- Free 1st Preview ($0): 1 watermarked 768px preview on your own yard photo + USDA Zone lookup + top 2 adapted plants. Auto-deletes after 7 days.
- Starter Pack ($9.99 one-time): 15 HD (2K) watermark-free designs, all 12 landscape styles, low-maintenance hardscape toggle, 180-day download window.
- Complete Yard Pack ($19.99 one-time): 40 HD (2K) watermark-free designs, 4-Style Side-by-Side Comparison Board, 1-page printable USDA Plant Reference PDF (common & Latin names, sun, mature size), 180-day download window.
- Refund policy: Automatic 1-click 14-day full refund if 0 HD designs have been generated. Failed renders never consume an allowance, and paid photos include 1 free alignment re-render.

## Privacy & Compliance
- EXIF / GPS stripping on upload before processing and storage.
- Uploaded homeowner photos are processed solely to generate requested previews via commercial visual APIs (BytePlus / Google Gemini) and are never used to train AI models.
- Retention: Free previews auto-delete after 7 days; paid projects auto-delete after 180 days.
- CCPA / GDPR deletion: 1-click permanent deletion of all photos and designs at ${siteUrl}/projects (requires typing DELETE).
- Disclaimer: Visual inspiration and USDA plant reference only — not a licensed construction blueprint or contractor quote.

## Core Pages
- Home: ${siteUrl}/
- Design Studio: ${siteUrl}/studio
- Pricing: ${siteUrl}/pricing
- Find My Order & Privacy Controls: ${siteUrl}/projects
- Privacy Policy: ${siteUrl}/privacy
- Terms of Use: ${siteUrl}/terms
- 14-Day Refund Policy: ${siteUrl}/refund

## Programmatic USDA Climate Zone Guides
- Backyard Design · USDA Zone 8b (Austin, Dallas, Charleston): ${siteUrl}/backyard-design-zone-8b
- Backyard Design · USDA Zone 4b (Minneapolis, St. Paul, Madison): ${siteUrl}/backyard-design-zone-4b
- Front Yard Design · USDA Zone 7b (Charlotte, Raleigh, Atlanta): ${siteUrl}/front-yard-design-zone-7b
- Patio Design · USDA Zone 9a (Houston, Orlando, Tucson): ${siteUrl}/patio-design-zone-9a
- Garden Design · USDA Zone 6a (Columbus, Denver, Kansas City): ${siteUrl}/garden-design-zone-6a
- Backyard Design · USDA Zone 7a: ${siteUrl}/backyard-design-zone-7a
- Backyard Design · USDA Zone 9a: ${siteUrl}/backyard-design-zone-9a
- Front Yard Design · USDA Zone 8b: ${siteUrl}/front-yard-design-zone-8b

## Comparisons
- TrueYard vs NeighborBrite: ${siteUrl}/trueyard-vs-neighborbrite
- TrueYard vs Yardflip: ${siteUrl}/trueyard-vs-yardflip
`;

export async function GET(): Promise<Response> {
  return new Response(LLMS_TXT_BODY, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
