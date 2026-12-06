"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createRealtimeClient } from "@neon/realtime/client";
import { drizzleParsers } from "@neon/realtime-drizzle/client";
import { RealtimeProvider } from "@neon/realtime-react";

type RealtimeClientInstance = ReturnType<typeof createRealtimeClient>;

const RealtimeReadyContext = createContext(false);

export function useRealtimeReady() {
  return useContext(RealtimeReadyContext);
}

export function RealtimeRoot({ children }: { children: ReactNode }) {
  const [client, setClient] = useState<RealtimeClientInstance | null>(null);

  useEffect(() => {
    const realtimeUrl = process.env.NEXT_PUBLIC_NEON_REALTIME_URL ?? "";
    if (!realtimeUrl) return;
    const instance = createRealtimeClient({
      url: realtimeUrl,
      parsers: { ...drizzleParsers },
    });
    setClient(instance);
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
