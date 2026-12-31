"use client";

import { useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import {
  Bell,
  ChevronRight,
  ExternalLink,
  HardDriveDownload,
  Newspaper,
  Settings,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-react";
import type { ClientTaskRecord, CompanyApplicability, LauncherTileKey } from "@/lib/compliance-suite";
import { SuiteAppLauncher } from "./SuiteAppLauncher";

export interface PracticeSetupConfig {
  defaultYear: string;
  auditorFirm: string;
  auditorMemNo: string;
  auditorFrn: string;
  trpName: string;
  trpId: string;
  officeEmail: string;
  officePhone: string;
  updatedAt?: string;
}

type LeftTab = "features" | "utility" | "setup";

interface PracticeHomeShellProps {
  tenantId: string;
  applicability: CompanyApplicability;
  assesseesCount: number;
  tasks: ClientTaskRecord[];
  practiceSetup: PracticeSetupConfig;
  busy: boolean;
  setBusy: (v: boolean) => void;
  onSelectTile: (tile: LauncherTileKey) => void;
  onOpenTab: (tab: "clients" | "tasks" | "letters" | "dms" | "chk" | "roc" | "cma" | "sft" | "xbrl" | "vat" | "serve" | "space") => void;
  onNavigateModule: (mod: "erp" | "gst" | "itr" | "tds" | "audit" | "payroll" | "bank" | "parties" | "resources") => void;
  onSetupSaved: (next: PracticeSetupConfig) => void;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}

export function PracticeHomeShell({
  tenantId,
  applicability,
  assesseesCount,
  tasks,
  practiceSetup,
  busy,
  setBusy,
  onSelectTile,
  onOpenTab,
  onNavigateModule,
  onSetupSaved,
  onStatus,
  onError,
}: PracticeHomeShellProps) {
  const [leftTab, setLeftTab] = useState<LeftTab>("features");
  const [form, setForm] = useState<PracticeSetupConfig>(practiceSetup);
  const [showGuide, setShowGuide] = useState(false);

  const openTasks = tasks.filter((t) => t.status !== "DONE").slice(0, 5);

  async function saveSetup(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_practice_setup", tenantId, ...form }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Setup save failed");
      if (json.store?.practiceSetup) onSetupSaved(json.store.practiceSetup);
      onStatus("Practice Setup (Default Year, Auditor & TRP details) saved.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Setup save failed");
    } finally {
      setBusy(false);
    }
  }

  const featureItems: Array<{ label: string; tag?: string; onClick: () => void; external?: string }> = [
    { label: `Client Master (${assesseesCount})`, onClick: () => onOpenTab("clients") },
    { label: "Challan (280 / 281)", onClick: () => onNavigateModule("itr") },
    { label: "IT & Other Forms (51 Schemas)", tag: "LIVE", onClick: () => onNavigateModule("itr") },
    { label: "Client Letters (6 Drafts)", onClick: () => onOpenTab("letters") },
    { label: "Departmental Letter / E-Proceeding", onClick: () => onOpenTab("clients") },
    { label: "Reports & Audit Verifier (Chk)", onClick: () => onOpenTab("chk") },
    { label: "Tax Calendar & Reminders", onClick: () => onOpenTab("tasks") },
    { label: "DSC & KYC Vault (DMS)", onClick: () => onOpenTab("dms") },
    { label: "Generate / Verify UDIN (ICAI)", onClick: () => undefined, external: "https://udin.icai.org/verify-udin" },
  ];

  const utilityItems: Array<{ label: string; onClick: () => void }> = [
    { label: "Full JSON Backup (Space)", onClick: () => onOpenTab("space") },
    { label: "Active / Deactive Party", onClick: () => onOpenTab("clients") },
    { label: "Manage Group Code", onClick: () => onOpenTab("clients") },
    { label: "Software-Wise Default Year", onClick: () => setLeftTab("setup") },
    { label: "GST Portal Schemas (35)", onClick: () => onNavigateModule("gst") },
    { label: "Ready Reckoner & 1961↔2025 Act", onClick: () => onOpenTab("clients") },
    { label: "Legacy VAT & Service Tax (ST-3)", onClick: () => onOpenTab("vat") },
    { label: "Banks & BRS Reconciliation", onClick: () => onNavigateModule("bank") },
  ];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
      {/* LEFT PANEL: Features | Utility | Setup */}
      <div className="lg:col-span-3 bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden flex flex-col">
        <div className="grid grid-cols-3 bg-slate-100 p-1 gap-1 text-[11px] font-bold">
          {(
            [
              ["features", "Features", Sparkles],
              ["utility", "Utility", Wrench],
              ["setup", "Setup", Settings],
            ] as const
          ).map(([id, lbl, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setLeftTab(id)}
              className={`inline-flex items-center justify-center gap-1 rounded-md py-1.5 transition ${
                leftTab === id ? "bg-[#4c3cce] text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Icon className="h-3 w-3 shrink-0" />
              <span>{lbl}</span>
            </button>
          ))}
        </div>

        <div className="p-2 flex-1">
          {leftTab === "features" && (
            <div className="divide-y divide-slate-100">
              {featureItems.map((it) =>
                it.external ? (
                  <a
                    key={it.label}
                    href={it.external}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center justify-between gap-2 px-2.5 py-2 text-[11px] font-semibold text-slate-700 hover:bg-indigo-50/70 hover:text-[#4c3cce] rounded-md transition"
                  >
                    <span className="truncate">{it.label}</span>
                    <ExternalLink className="h-3 w-3 text-slate-400 shrink-0" />
                  </a>
                ) : (
                  <button
                    key={it.label}
                    type="button"
                    onClick={it.onClick}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 text-left text-[11px] font-semibold text-slate-700 hover:bg-indigo-50/70 hover:text-[#4c3cce] rounded-md transition"
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span className="truncate">{it.label}</span>
                      {it.tag && (
                        <span className="rounded bg-emerald-100 px-1 py-0.5 text-[8px] font-bold text-emerald-800 shrink-0">
                          {it.tag}
                        </span>
                      )}
                    </span>
                    <ChevronRight className="h-3 w-3 text-slate-400 shrink-0" />
                  </button>
                )
              )}
            </div>
          )}

          {leftTab === "utility" && (
            <div className="divide-y divide-slate-100">
              {utilityItems.map((it) => (
                <button
                  key={it.label}
                  type="button"
                  onClick={it.onClick}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 text-left text-[11px] font-semibold text-slate-700 hover:bg-indigo-50/70 hover:text-[#4c3cce] rounded-md transition"
                >
                  <span className="truncate">{it.label}</span>
                  <ChevronRight className="h-3 w-3 text-slate-400 shrink-0" />
                </button>
              ))}
            </div>
          )}

          {leftTab === "setup" && (
            <form onSubmit={saveSetup} className="space-y-2 p-1 text-[11px]">
              <label className="block">
                <span className="text-[10px] font-semibold text-slate-500">Default Year / Tax Year</span>
                <select
                  value={form.defaultYear}
                  onChange={(e) => setForm((p) => ({ ...p, defaultYear: e.target.value }))}
                  className="mt-0.5 w-full rounded border border-slate-300 bg-white px-2 py-1 font-semibold"
                >
                  <option value="AY_2024_25">A.Y. 2024-25</option>
                  <option value="AY_2025_26">A.Y. 2025-26</option>
                  <option value="AY_2026_27">A.Y. 2026-27</option>
                  <option value="TY_2026_27">Tax Year 2026-27</option>
                  <option value="TY_2027_28">Tax Year 2027-28</option>
                </select>
              </label>
              <input value={form.auditorFirm} onChange={(e) => setForm((p) => ({ ...p, auditorFirm: e.target.value }))} placeholder="Auditor / CA Firm Name" className="w-full rounded border border-slate-300 px-2 py-1" />
              <div className="grid grid-cols-2 gap-1.5">
                <input value={form.auditorMemNo} onChange={(e) => setForm((p) => ({ ...p, auditorMemNo: e.target.value }))} placeholder="ICAI Mem No" className="rounded border border-slate-300 px-2 py-1 font-mono" />
                <input value={form.auditorFrn} onChange={(e) => setForm((p) => ({ ...p, auditorFrn: e.target.value }))} placeholder="FRN" className="rounded border border-slate-300 px-2 py-1 font-mono" />
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <input value={form.trpName} onChange={(e) => setForm((p) => ({ ...p, trpName: e.target.value }))} placeholder="TRP Name" className="rounded border border-slate-300 px-2 py-1" />
                <input value={form.trpId} onChange={(e) => setForm((p) => ({ ...p, trpId: e.target.value }))} placeholder="TRP ID" className="rounded border border-slate-300 px-2 py-1 font-mono" />
              </div>
              <input value={form.officeEmail} onChange={(e) => setForm((p) => ({ ...p, officeEmail: e.target.value }))} placeholder="Office Email (Outgoing Ref)" className="w-full rounded border border-slate-300 px-2 py-1" />
              <input value={form.officePhone} onChange={(e) => setForm((p) => ({ ...p, officePhone: e.target.value }))} placeholder="Office Phone" className="w-full rounded border border-slate-300 px-2 py-1" />
              <button type="submit" disabled={busy} className="w-full rounded-lg bg-[#4c3cce] py-1.5 font-bold text-white hover:bg-[#3f31b8]">
                Save Practice Setup
              </button>
            </form>
          )}
        </div>
      </div>

      {/* CENTER PANEL: 17-App Software Launcher Grid */}
      <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-3.5 shadow-sm space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-extrabold text-slate-900">Software Suite — 17 Integrated Apps</div>
          <span className="text-[10px] text-slate-500">ON = Ready • N/A = Profile • OLD = Legacy</span>
        </div>
        <SuiteAppLauncher applicability={applicability} onSelectTile={onSelectTile} />
      </div>

      {/* RIGHT PANEL: News, Backup Reminder & Upcoming Due Dates */}
      <div className="lg:col-span-3 space-y-3">
        <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-sm space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-slate-900">
            <span className="flex items-center gap-1.5"><Newspaper className="h-3.5 w-3.5 text-[#4c3cce]" /> Live Practice Status</span>
            <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[9px] font-bold text-emerald-700">ONLINE</span>
          </div>
          <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-[10px] text-amber-900 space-y-1">
            <div className="font-bold flex items-center gap-1"><HardDriveDownload className="h-3 w-3" /> Backup Reminder</div>
            <p>Your PostgreSQL data is atomic — export a local JSON snapshot regularly for offline safety.</p>
            <button type="button" onClick={() => onOpenTab("space")} className="font-bold text-[#4c3cce] hover:underline">Open Space &amp; Backup →</button>
          </div>
          <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono">
            <div className="rounded border border-slate-200 bg-slate-50 px-2 py-1.5">ITD: <strong>51</strong> forms</div>
            <div className="rounded border border-slate-200 bg-slate-50 px-2 py-1.5">GST: <strong>35</strong> schemas</div>
            <div className="rounded border border-slate-200 bg-slate-50 px-2 py-1.5">HSN: <strong>22.6k</strong></div>
            <div className="rounded border border-slate-200 bg-slate-50 px-2 py-1.5">Customs: <strong>18</strong></div>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-sm space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-slate-900">
            <span className="flex items-center gap-1.5"><Bell className="h-3.5 w-3.5 text-amber-600" /> Upcoming Reminders</span>
            <button type="button" onClick={() => onOpenTab("tasks")} className="text-[10px] font-semibold text-[#4c3cce] hover:underline">View All</button>
          </div>
          {openTasks.length > 0 ? (
            <div className="space-y-1.5">
              {openTasks.map((t) => (
                <div key={t.id} className="rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1.5 text-[10px]">
                  <div className="font-bold text-slate-800 truncate">{t.title}</div>
                  <div className="font-mono text-slate-500">{formatDateDdMmYy(t.dueDate)} • {t.category}</div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[10px] text-slate-400">No open tasks. Open Tasks &amp; Calendar to load statutory due dates.</p>
          )}
          <div className="pt-1 border-t border-slate-100 text-[10px] text-slate-500 flex items-center justify-between gap-1">
            <span className="flex items-center gap-1 min-w-0">
              <ShieldCheck className="h-3 w-3 text-emerald-600 shrink-0" />
              <span className="truncate">{practiceSetup.auditorFirm || "Add CA / Auditor Firm in Setup"}</span>
            </span>
            <button type="button" onClick={() => setShowGuide((v) => !v)} className="font-bold text-[#4c3cce] hover:underline shrink-0">
              {showGuide ? "Hide Guide" : "User Guide"}
            </button>
          </div>
        </div>
      </div>

      {showGuide && (
        <div className="lg:col-span-12 rounded-xl border border-indigo-200 bg-indigo-50/50 p-3.5 text-[11px] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-[#4c3cce]">Quick Start User Training — ERP, Non-ERP &amp; Multi-Client Flow</span>
            <a href="/guide" target="_blank" rel="noreferrer" className="rounded bg-[#4c3cce] px-2.5 py-1 text-[10px] font-bold text-white">
              Open Full Video Academy (10 Modules) ↗
            </a>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            <div className="rounded-lg bg-white border border-indigo-100 p-2.5"><strong>1. Sign-Up &amp; Mode:</strong> Verify access code, pick <em>ERP Only</em>, <em>Non-ERP / CA Suite</em>, or <em>Both</em> (change anytime).</div>
            <div className="rounded-lg bg-white border border-indigo-100 p-2.5"><strong>2. Multi-Client Desk:</strong> Open <em>Client Desk</em> → click <em>+ ADD</em> or <em>Import ITR JSON/XML</em> to manage up to 2,000 clients with Masked PAN.</div>
            <div className="rounded-lg bg-white border border-indigo-100 p-2.5"><strong>3. Track Filing:</strong> Switch <em>Tax / TDS Q1–Q4 / Bal / ROC / CMA / SFT / GST / 26AS / BRS</em> and click status pill to cycle Pending → Filed → E-Verify.</div>
            <div className="rounded-lg bg-white border border-indigo-100 p-2.5"><strong>4. Full Books &amp; Backup:</strong> For separate double-entry books, add an Entity via <em>Manage Companies</em>. Export backups regularly in <em>Space</em>.</div>
          </div>
        </div>
      )}
    </div>
  );
}
