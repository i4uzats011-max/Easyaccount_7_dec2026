import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { RealtimeRoot } from "@/components/RealtimeRoot";
import { ReduxProvider } from "@/components/ReduxProvider";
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
  title: "EasyAccount India | GST Billing, Double-Entry & Cloud ERP",
  description:
    "Unified Tally Speed, Zoho Books Clarity & SAP Double-Entry Accounting for Indian GST/Non-GST Multi-Company Groups, e-Way Bill, AS-2 Import BOE, EPF/ESIC & Cloud BYOS.",
};

const CRYPTO_POLYFILL_INLINE = `(function(){try{var c=globalThis.crypto;if(c&&typeof c.randomUUID!=="function"){var fn=function(){var b=new Uint8Array(16);if(typeof c.getRandomValues==="function"){c.getRandomValues(b)}else{for(var i=0;i<16;i++)b[i]=Math.floor(Math.random()*256)}b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;var h="";for(var j=0;j<16;j++)h+=("0"+b[j].toString(16)).slice(-2);return h.slice(0,8)+"-"+h.slice(8,12)+"-"+h.slice(12,16)+"-"+h.slice(16,20)+"-"+h.slice(20)};try{Object.defineProperty(c,"randomUUID",{value:fn,configurable:true})}catch(e){if(typeof Crypto!=="undefined"){Object.defineProperty(Crypto.prototype,"randomUUID",{value:fn,configurable:true})}}}}catch(e){}})();`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: CRYPTO_POLYFILL_INLINE }} />
      </head>
      <body className="min-h-full flex flex-col bg-slate-950 text-slate-100">
        <ReduxProvider>
          <RealtimeRoot>{children}</RealtimeRoot>
        </ReduxProvider>
      </body>
    </html>
  );
}
