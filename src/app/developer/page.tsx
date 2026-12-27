import { Code2, ArrowLeft } from "lucide-react";
import Link from "next/link";
import { StandaloneDeveloperClient } from "@/components/StandaloneDeveloperClient";

export default function DeveloperPage() {
  return (
    <div className="min-h-screen bg-[#f5f7fb] text-slate-900">
      <header className="bg-[#1c1f2e] text-white px-6 py-3.5 flex items-center justify-between border-b border-white/10">
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 rounded-xl bg-[#4c3cce] flex items-center justify-center shadow-sm">
            <Code2 className="h-5 w-5 text-white" />
          </div>
          <div>
            <div className="font-bold text-sm">EasyAccount Developer Portal</div>
            <div className="text-[11px] text-slate-300">
              Standalone PostgreSQL-Authenticated Admin &amp; System Redo Console
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/auth/sign-in"
            className="whitespace-nowrap rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-semibold hover:bg-white/20"
          >
            User Login
          </Link>
          <Link
            href="/"
            className="whitespace-nowrap inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3 py-1.5 text-xs font-semibold hover:bg-[#3f31b8]"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Workspace
          </Link>
        </div>
      </header>
      <main className="max-w-6xl mx-auto p-6">
        <StandaloneDeveloperClient />
      </main>
    </div>
  );
}
