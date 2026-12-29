"use client";

import {
  Archive,
  BarChart3,
  BookCheck,
  Building2,
  Calculator,
  FileCheck2,
  FileCode2,
  FileSpreadsheet,
  FolderLock,
  HardDrive,
  History,
  Landmark,
  Receipt,
  Scale,
  ShieldCheck,
  Users,
  Wallet,
} from "lucide-react";
import {
  LAUNCHER_17_TILES,
  type CompanyApplicability,
  type LauncherTileKey,
} from "@/lib/compliance-suite";

const TILE_ICON_MAP: Record<LauncherTileKey, typeof Calculator> = {
  tax: Calculator,
  tds: FileSpreadsheet,
  gst: Receipt,
  roc: Building2,
  bal: Scale,
  pay: Users,
  dms: FolderLock,
  xbrl: FileCode2,
  cma: BarChart3,
  sft: FileCheck2,
  bill: BookCheck,
  chk: ShieldCheck,
  vat: History,
  serve: Archive,
  space: HardDrive,
  as26: Landmark,
  brs: Wallet,
};

const TONE_CLASSES: Record<string, string> = {
  amber: "bg-amber-50 text-amber-700 border-amber-200",
  indigo: "bg-indigo-50 text-[#4c3cce] border-indigo-200",
  blue: "bg-blue-50 text-blue-700 border-blue-200",
  purple: "bg-purple-50 text-purple-700 border-purple-200",
  sky: "bg-sky-50 text-sky-700 border-sky-200",
  emerald: "bg-emerald-50 text-emerald-700 border-emerald-200",
  slate: "bg-slate-100 text-slate-700 border-slate-200",
  violet: "bg-violet-50 text-violet-700 border-violet-200",
  teal: "bg-teal-50 text-teal-700 border-teal-200",
  rose: "bg-rose-50 text-rose-700 border-rose-200",
  orange: "bg-orange-50 text-orange-700 border-orange-200",
  cyan: "bg-cyan-50 text-cyan-700 border-cyan-200",
};

export interface SuiteAppLauncherProps {
  applicability?: CompanyApplicability;
  compact?: boolean;
  onSelectTile: (tile: LauncherTileKey) => void;
}

export function SuiteAppLauncher({ applicability, compact = false, onSelectTile }: SuiteAppLauncherProps) {
  return (
    <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
      {LAUNCHER_17_TILES.map((t) => {
        const Icon = TILE_ICON_MAP[t.key];
        const isNa = Boolean(applicability && t.serviceKey && !applicability.applicableServices[t.serviceKey]);
        const isLegacy = t.badge === "LEGACY";
        const tone = TONE_CLASSES[t.tone] || TONE_CLASSES.indigo;

        return (
          <button
            key={t.key}
            type="button"
            onClick={() => onSelectTile(t.key)}
            title={`${t.label} — ${t.subtitle}`}
            className={`group rounded-xl border bg-white text-left transition hover:border-[#4c3cce] hover:shadow-sm ${
              compact ? "p-2.5" : "p-3"
            } ${isNa ? "opacity-65 border-slate-200/80" : "border-slate-200"}`}
          >
            <div className="flex items-start justify-between gap-1">
              <div className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border ${tone} group-hover:scale-105 transition`}>
                <Icon className="h-4 w-4" />
              </div>
              <span
                className={`rounded px-1 py-0.5 text-[8px] font-bold uppercase tracking-wide ${
                  isNa
                    ? "bg-slate-100 text-slate-500"
                    : isLegacy
                      ? "bg-amber-50 text-amber-700"
                      : "bg-emerald-50 text-emerald-700"
                }`}
              >
                {isNa ? "N/A" : isLegacy ? "OLD" : "ON"}
              </span>
            </div>
            <div className="mt-2 text-xs font-extrabold text-slate-900 leading-tight">{t.label}</div>
            {!compact && (
              <div className="mt-0.5 text-[10px] text-slate-500 truncate">{t.subtitle}</div>
            )}
          </button>
        );
      })}
    </div>
  );
}
