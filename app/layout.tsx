import type { Metadata } from "next";
import { AnalyticsScripts } from "@/components/AnalyticsScripts";
import "./globals.css";

const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://trueyardai.com").replace(/\/+$/, "");

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  alternates: {
    canonical: "/",
  },
  title: "TrueYard — AI Landscape Design That Keeps Your House & Fence Intact",
  description:
    "Upload one photo of your yard and preview realistic backyard or front yard ideas tailored to your US ZIP code and USDA plant zone. Free 1st preview. One-time payment, zero subscriptions.",
  openGraph: {
    type: "website",
    siteName: "TrueYard",
    title: "TrueYard — AI Landscape Design That Keeps Your House & Fence Intact",
    description:
      "Preview realistic backyard or front yard designs tailored to your US ZIP code and USDA plant zone. Free 1st preview, one-time packs, zero subscriptions.",
    url: siteUrl,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,500;0,9..144,600;1,9..144,500&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <AnalyticsScripts />
        {children}
      </body>
    </html>
  );
}
