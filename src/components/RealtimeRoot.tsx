"use client";

import "@/lib/crypto-polyfill";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createRealtimeClient } from "@neon/realtime/client";
import { drizzleParsers } from "@neon/realtime-drizzle/client";
import { RealtimeProvider } from "@neon/realtime-react";

type RealtimeClientInstance = ReturnType<typeof createRealtimeClient>;

const RealtimeReadyContext = createContext(false);

export function useRealtimeReady() {
  return useContext(RealtimeReadyContext);
}

function ensureCryptoRandomUuid() {
  if (typeof window === "undefined") return;
  const c = window.crypto;
  if (c && typeof c.randomUUID === "function") return;
  const polyfill = (): `${string}-${string}-${string}-${string}-${string}` => {
    const bytes = new Uint8Array(16);
    if (c && typeof c.getRandomValues === "function") {
      c.getRandomValues(bytes);
    } else {
      for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` as `${string}-${string}-${string}-${string}-${string}`;
  };
  try {
    if (c) {
      Object.defineProperty(c, "randomUUID", {
        value: polyfill,
        configurable: true,
      });
    }
  } catch {
    // ignore if browser locks crypto object
  }
}

export function RealtimeRoot({ children }: { children: ReactNode }) {
  const [client, setClient] = useState<RealtimeClientInstance | null>(null);

  useEffect(() => {
    ensureCryptoRandomUuid();
    const realtimeUrl = process.env.NEXT_PUBLIC_NEON_REALTIME_URL ?? "";
    if (!realtimeUrl) return;
    try {
      const instance = createRealtimeClient({
        url: realtimeUrl,
        parsers: { ...drizzleParsers },
      });
      setClient(instance);
    } catch (err) {
      console.warn("[RealtimeRoot] Realtime client disabled in this context:", err);
    }
  }, []);

  if (!client) {
    return (
      <RealtimeReadyContext.Provider value={false}>
        {children}
      </RealtimeReadyContext.Provider>
    );
  }

  return (
    <RealtimeReadyContext.Provider value={true}>
      <RealtimeProvider client={client}>{children}</RealtimeProvider>
    </RealtimeReadyContext.Provider>
  );
}
