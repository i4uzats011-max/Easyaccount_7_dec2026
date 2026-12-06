import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { RealtimeRoot } from "@/components/RealtimeRoot";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "FinLedger SAP Cloud | Multi-Company Enterprise Accounting",
  description:
    "SAP-grade Multi-Tenant, GST/Non-GST, Double-Entry Accounting, TDS/Payroll, BYOS Multi-Cloud Vault, powered by Neon.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-slate-950 text-slate-100">
        <RealtimeRoot>{children}</RealtimeRoot>
      </body>
    </html>
  );
}
