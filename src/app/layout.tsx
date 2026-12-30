import type { Metadata, Viewport } from "next";
import { Chakra_Petch, Geist, Geist_Mono } from "next/font/google";

import { PullTip } from "@/components/pull-tip";
import { Saving } from "@/components/saving";
import { Tooltip } from "@/from-frontend/components/desk/Tooltip";

import "./globals.css";

const body = Geist({ subsets: ["latin"], variable: "--font-body", display: "swap" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono", display: "swap" });
// The wordmark's face (components/logo.tsx), Court Vision's too.
const wordmark = Chakra_Petch({ subsets: ["latin"], weight: "700", variable: "--font-wordmark" });

export const metadata: Metadata = {
  title: "Backboard",
  description: "Where a project's work is organized: nested rows, each with a doc.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${body.variable} ${mono.variable} ${wordmark.variable}`}>
      <body>
        <Saving>{children}</Saving>
        <Tooltip className="tip" />
        <PullTip />
      </body>
    </html>
  );
}
