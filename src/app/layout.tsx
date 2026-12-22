import type { Metadata } from "next";
import { Montserrat } from "next/font/google";
import "./globals.css";

// Karam Al Arab's typeface (karam-alarab.com).
const montserrat = Montserrat({ subsets: ["latin"], variable: "--font-montserrat", display: "swap" });

export const metadata: Metadata = {
  title: "Payment vouchers, Karam Al Arab",
  icons: { icon: "/brand/karam-alarab-favicon.png" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={montserrat.variable}>
      <body>{children}</body>
    </html>
  );
}
