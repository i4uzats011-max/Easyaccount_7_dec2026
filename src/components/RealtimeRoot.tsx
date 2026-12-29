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
    // Global non-blocking browser failure capture → feeds System Error Log & Continuous ML Learner
    const seen = new Set<string>();
    let sentCount = 0;
    const reportClientError = (source: string, message: string, errorCode?: string) => {
      if (sentCount >= 5) return;
      const trimmed = (message || "").trim();
      if (!trimmed || /error-log|ResizeObserver loop/i.test(trimmed)) return;
      const key = `${source}|${trimmed.slice(0, 80)}`;
      if (seen.has(key)) return;
      seen.add(key);
      sentCount += 1;
      void fetch("/api/ml/error-log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "log",
          source,
          message: trimmed.slice(0, 350),
          errorCode,
          context: { path: window.location.pathname },
        }),
      }).catch(() => {});
    };
    const onWinErr = (ev: ErrorEvent) => {
      if (!ev?.message) return;
      reportClientError("ui:window.onerror", ev.message, "WINDOW_ERROR");
    };
    const onRejection = (ev: PromiseRejectionEvent) => {
      const msg = ev?.reason instanceof Error ? ev.reason.message : String(ev?.reason || "");
      if (!msg) return;
      reportClientError("ui:unhandledrejection", msg, "UNHANDLED_REJECTION");
    };
    window.addEventListener("error", onWinErr);
    window.addEventListener("unhandledrejection", onRejection);

    const realtimeUrl = process.env.NEXT_PUBLIC_NEON_REALTIME_URL ?? "";
    if (realtimeUrl) {
      try {
        const instance = createRealtimeClient({
          url: realtimeUrl,
          parsers: { ...drizzleParsers },
        });
        setClient(instance);
      } catch (err) {
        console.warn("[RealtimeRoot] Realtime client disabled in this context:", err);
      }
    }
    return () => {
      window.removeEventListener("error", onWinErr);
      window.removeEventListener("unhandledrejection", onRejection);
    };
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
