import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { auth } from "@/lib/auth/server";
import { RamaAiChatClient } from "@/components/RamaAiChatClient";

export const metadata: Metadata = {
  title: "Rama AI — Employee Chat (Gemma 4 & Llama 3) | EasyAccount India",
  description:
    "ChatGPT-style AI assistant for EasyAccount employees powered by Gemma 4 and Llama 3.",
};

async function RamaAiPageContent() {
  await connection();
  let signedInUserName: string | null = null;
  try {
    const { data: session } = await auth.getSession();
    signedInUserName = session?.user?.name || session?.user?.email?.split("@")[0] || null;
  } catch {
    signedInUserName = null;
  }
  return <RamaAiChatClient signedInUserName={signedInUserName} />;
}

export default function Rama1Page() {
  return (
    <Suspense
      fallback={
        <div className="flex h-[100dvh] w-full items-center justify-center bg-[#212121] text-sm text-zinc-400">
          Loading Rama AI (Gemma 4 &amp; Llama 3)...
        </div>
      }
    >
      <RamaAiPageContent />
    </Suspense>
  );
}
