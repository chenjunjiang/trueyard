import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "My Yard Projects, Order Recovery & Privacy Deletion — TrueYard",
  description:
    "Recover your HD yard designs and USDA Plant Guide PDFs via email code, request a 14-day unused refund, or permanently delete your uploaded house photos.",
  alternates: {
    canonical: "/projects",
  },
};

export default function ProjectsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
