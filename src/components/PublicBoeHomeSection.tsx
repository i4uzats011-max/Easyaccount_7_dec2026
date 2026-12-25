"use client";

import { UtilitiesPanel } from "./UtilitiesPanel";

export function PublicBoeHomeSection() {
  return (
    <div id="public-boe-json" className="w-full rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:p-6 text-slate-900 shadow-2xl">
      <UtilitiesPanel publicMode />
    </div>
  );
}
