import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Yard Design Studio — Upload Photo & Match Your USDA Zone | TrueYard",
  description:
    "Upload 1 yard photo, enter your 5-digit US ZIP code for instant USDA Hardiness Zone matching, and preview realistic landscape ideas keeping your house and fence intact.",
  alternates: {
    canonical: "/studio",
  },
};

export default function StudioLayout({ children }: { children: React.ReactNode }) {
  return children;
}
