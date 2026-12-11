import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Horizon Sales Performance", template: "%s · Horizon Sales Performance" },
  description: "Internal sales performance dashboard for Horizon Structures.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
