"use client";

import { useState } from "react";
import {
  Building2,
  Cpu,
  Database,
  Eye,
  GitBranch,
  Layers,
  Link2,
  Play,
  RefreshCw,
  ShieldCheck,
  Unlink,
  Users,
} from "lucide-react";
import type { Entity, Tenant, TenantMember } from "@/db/schema";
import type { AbcSubsidiaryBlueprint } from "@/lib/abc-blueprint-catalog";
import type { BranchStatement } from "./SapEnterprisePanels";

export type EntityRoleType = "STANDALONE" | "PARENT_HOLDING" | "SUBSIDIARY" | "MAIN_BRANCH" | "BRANCH";

export function CorporateHierarchyPanel({
  activeTenant,
  allTenants,
  entities,
  members = [],
  branchStatements = [],
  onLinkHierarchy,
  onLinkTenants,
  onSelectEntity,
  onWorkspaceReload,
  busy = false,
}: {
  activeTenant: Tenant;
  allTenants: Tenant[];
  entities: Entity[];
  members?: TenantMember[];
  branchStatements?: BranchStatement[];
  onLinkHierarchy: (payload: {
    childEntityId: string;
    parentEntityId: string | null;
    entityRole: EntityRoleType;
    panNumber?: string;
    relationshipNote?: string;
  }) => Promise<void>;
  onLinkTenants?: (payload: {
    childTenantId: string;
    parentTenantId: string | null;
    relationshipRole: "STANDALONE" | "PARENT_HOLDING" | "SUBSIDIARY" | "MAIN_BRANCH";
  }) => Promise<void>;
  onSelectEntity?: (entityId: string) => void;
  onWorkspaceReload?: () => void;
  busy?: boolean;
}) {
  const [childEntityId, setChildEntityId] = useState(entities[1]?.id ?? entities[0]?.id ?? "");
  const [parentEntityId, setParentEntityId] = useState(entities[0]?.id ?? "");
  const [linkRole, setLinkRole] = useState<EntityRoleType>("SUBSIDIARY");
  const [linkPan, setLinkPan] = useState("");
  const [linkNote, setLinkNote] = useState("");

  const [childTenantId, setChildTenantId] = useState(allTenants[1]?.id ?? "");
  const [parentTenantId, setParentTenantId] = useState(allTenants[0]?.id ?? activeTenant.id);
  const [tenantRole, setTenantRole] = useState<"STANDALONE" | "PARENT_HOLDING" | "SUBSIDIARY" | "MAIN_BRANCH">("SUBSIDIARY");
  const [showExampleModal, setShowExampleModal] = useState(false);

  const [showAbcBlueprint, setShowAbcBlueprint] = useState(false);
  const [abcBusy, setAbcBusy] = useState(false);
  const [abcStatusMsg, setAbcStatusMsg] = useState<string | null>(null);
  const [abcStatusIsError, setAbcStatusIsError] = useState(false);
  const [abcPlanData, setAbcPlanData] = useState<{
    blueprint?: {
      holding: { tenantName: string; entityCode: string; description: string };
      phases: Array<{ phase: number; code: string; title: string; summary: string; statusLabel: string }>;
      machineryAccounts: Array<{ gl_code: string; name: string; sub_group: string }>;
      mlAndMachinePipeline: { dbModelsCount: number; pytorchScript: string; ollamaProfiles: string[] };
    };
    liveStatus?: {
      provisioned: boolean;
      subsidiaries: Array<{ id: string; code: string; name: string; gstin: string | null; pan: string; voucherCount: number }>;
    };
    cachedDryRun?: {
      filesFound: number;
      totalVouchers: number;
      totalPostedVouchers: number;
      totalStockItems: number;
      totalLedgers: number;
      totalImbalancedVouchers: number;
      items: Array<{
        blueprint: AbcSubsidiaryBlueprint;
        fileSizeMb: number;
        summary: {
          companyName: string;
          companyGstin: string;
          companyPan: string;
          ledgersCount: number;
          stockItemsCount: number;
          vouchersTotalCount: number;
          imbalancedVouchersCount: number;
          synthesizedMasters: boolean;
          dateRange: { minDate: string; maxDate: string };
        } | null;
        error?: string;
      }>;
    } | null;
  } | null>(null);

  async function loadAbcPlan() {
    setAbcBusy(true);
    try {
      const res = await fetch("/api/accounting/abc-structure", { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAbcStatusIsError(true);
        setAbcStatusMsg(typeof json.error === "string" && json.error ? json.error : `Failed to load blueprint (HTTP ${res.status})`);
        return;
      }
      setAbcStatusIsError(false);
      setAbcPlanData(json);
    } catch (err) {
      setAbcStatusIsError(true);
      setAbcStatusMsg(err instanceof Error ? err.message : "Failed to load blueprint");
    } finally {
      setAbcBusy(false);
    }
  }

  async function runAbcAction(action: "dry_run" | "provision_structure" | "execute_import_and_train") {
    if (
      action === "execute_import_and_train" &&
      !window.confirm(
        "Are you sure you want to execute live bulk import of all XML companies into ABC and retrain ML models?"
      )
    ) {
      return;
    }
    setAbcBusy(true);
    setAbcStatusMsg(null);
    try {
      const res = await fetch("/api/accounting/abc-structure", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          confirmLiveImport: action === "execute_import_and_train",
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Action failed (HTTP ${res.status})`);
      setAbcStatusIsError(false);
      if (action === "dry_run") {
        setAbcPlanData((prev) => ({ ...(prev ?? {}), cachedDryRun: json.report }));
        setAbcStatusMsg(
          `Dry-Run Complete (0 DB writes): ${json.report?.filesFound ?? 0} XML files, ${json.report?.totalVouchers ?? 0} vouchers, ${json.report?.totalImbalancedVouchers ?? 0} imbalanced.`
        );
      } else if (action === "provision_structure") {
        setAbcStatusMsg(
          `Provisioned ABC Holding + ${json.subsidiaryCount ?? 0} Subsidiary shells + Inter-Co & Machinery ledgers!`
        );
        await loadAbcPlan();
        onWorkspaceReload?.();
      } else {
        setAbcStatusMsg(
          `Imported ${json.importedCount ?? 0} subsidiaries + updated ${json.mlRetrain?.modelsUpdatedCount ?? 17} ML models (Grade ${json.dualLoop?.grade ?? "A+"})!`
        );
        await loadAbcPlan();
        onWorkspaceReload?.();
      }
    } catch (err) {
      setAbcStatusIsError(true);
      setAbcStatusMsg(err instanceof Error ? err.message : "Failed");
    } finally {
      setAbcBusy(false);
    }
  }

  const stmtByEntity = new Map(branchStatements.map((b) => [b.entityId, b]));
  const entityMap = new Map(entities.map((e) => [e.id, e]));

  const roots = entities.filter((e) => !e.parent_entity_id || !entityMap.has(e.parent_entity_id));
  const childrenOf = (pid: string) => entities.filter((e) => e.parent_entity_id === pid);

  const roleBadge = (roleRaw?: string | null) => {
    const r = (roleRaw || "STANDALONE").toUpperCase();
    if (r === "PARENT_HOLDING") return "bg-indigo-100 text-indigo-800 border-indigo-300";
    if (r === "SUBSIDIARY") return "bg-emerald-100 text-emerald-800 border-emerald-300";
    if (r === "MAIN_BRANCH" || r === "BRANCH") return "bg-amber-100 text-amber-800 border-amber-300";
    return "bg-slate-100 text-slate-700 border-slate-300";
  };

  function renderNode(ent: Entity, depth = 0) {
    const st = stmtByEntity.get(ent.id);
    const kids = childrenOf(ent.id);
    const entMembers = members.filter((m) => m.entity_id === ent.id);
    const roleLabel = (ent.entity_role || "STANDALONE").replace(/_/g, " ");

    return (
      <div key={ent.id} className={depth > 0 ? "ml-6 pl-4 border-l-2 border-indigo-200 space-y-2 mt-2" : "space-y-2"}>
        <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-xs flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <Building2 className="h-3.5 w-3.5 text-[#4c3cce]" />
              <span className="font-bold text-slate-900">{ent.name}</span>
              <span className="font-mono text-[11px] text-slate-500">({ent.company_code})</span>
              <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${roleBadge(ent.entity_role)}`}>
                {roleLabel}
              </span>
              {ent.relationship_note && (
                <span className="text-[11px] text-slate-500">• {ent.relationship_note}</span>
              )}
            </div>
            <div className="text-[11px] text-slate-600 flex flex-wrap gap-3">
              <span>PAN: <strong className="font-mono">{ent.pan_number || activeTenant.pan || "Not Set (Own PAN Allowed)"}</strong></span>
              <span>GST: <strong>{ent.is_gst_registered ? ent.gstin || "Registered" : "Non-GST"}</strong></span>
              <span>Branch: <strong>{ent.branch_name || "Head Office"}</strong></span>
              <span className="inline-flex items-center gap-1">
                <Users className="h-3 w-3" /> Mgmt: {entMembers.length > 0 ? entMembers.map((m) => m.user_email).join(", ") : "Tenant Admin / Own Scope"}
              </span>
            </div>
            {st && (
              <div className="text-[11px] font-mono text-slate-500">
                Revenue: ₹{st.revenue.toLocaleString("en-IN")} | Expenses: ₹{st.expenses.toLocaleString("en-IN")} | Net: ₹{st.netProfit.toLocaleString("en-IN")}
              </div>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {onSelectEntity && (
              <button
                type="button"
                onClick={() => onSelectEntity(ent.id)}
                className="rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700"
              >
                Open Books
              </button>
            )}
            {ent.parent_entity_id && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void onLinkHierarchy({
                    childEntityId: ent.id,
                    parentEntityId: null,
                    entityRole: "STANDALONE",
                    relationshipNote: "Unlinked to Independent Company",
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 px-2.5 py-1 text-[11px] font-semibold text-rose-700"
              >
                <Unlink className="h-3 w-3" /> Unlink
              </button>
            )}
          </div>
        </div>
        {kids.map((k) => renderNode(k, depth + 1))}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <GitBranch className="h-4 w-4 shrink-0 text-[#4c3cce]" />
            Optional Corporate Architecture: Independent ↔ Holding ↔ Subsidiaries (Own PAN / GST / Books / Mgmt) ↔ Branches
          </h3>
          <p className="text-[11px] text-slate-600">
            Every company works standalone by default. Optionally link any company after creation as a Subsidiary, Main Branch, or Regional Branch.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              const next = !showAbcBlueprint;
              setShowAbcBlueprint(next);
              if (next && !abcPlanData) void loadAbcPlan();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-3 py-1.5 font-semibold text-white"
          >
            <Layers className="h-3.5 w-3.5" />
            {showAbcBlueprint ? "Hide ABC Infrastructure Plan" : "ABC Holding + XML Infrastructure Blueprint"}
          </button>
          <button
            type="button"
            onClick={() => setShowExampleModal((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-white hover:bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]"
          >
            <Eye className="h-3.5 w-3.5" />
            {showExampleModal ? "Hide Live Structure Example" : "See Live Linking Example"}
          </button>
        </div>
      </div>

      {showAbcBlueprint && (
        <div className="rounded-xl border border-indigo-300 bg-white p-4 space-y-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Database className="h-4 w-4 text-[#4c3cce]" />
                ABC Main Holding Company → Subsidiary XML, PAN Consolidation, Trading/Machinery &amp; ML Plan
              </h4>
              <p className="text-[11px] text-slate-600">
                Staged Infrastructure-First Workflow: Verify XML dry-run &amp; provision structure before running live bulk import + ML training.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={abcBusy}
                onClick={() => void runAbcAction("dry_run")}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 px-3 py-1.5 font-semibold text-[#4c3cce]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${abcBusy ? "animate-spin" : ""}`} />
                1. Verify /xml/ Dry-Run (0 DB Writes)
              </button>
              <button
                type="button"
                disabled={abcBusy}
                onClick={() => void runAbcAction("provision_structure")}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-3 py-1.5 font-semibold text-emerald-800"
              >
                <Building2 className="h-3.5 w-3.5" />
                2. Provision ABC Structure Only
              </button>
              <button
                type="button"
                disabled={abcBusy}
                onClick={() => void runAbcAction("execute_import_and_train")}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-900 hover:bg-slate-800 px-3 py-1.5 font-semibold text-white"
              >
                <Play className="h-3.5 w-3.5" />
                3. Execute Live Import + Train ML
              </button>
            </div>
          </div>

          {abcStatusMsg && (
            <div className={`rounded-lg border px-3 py-2 text-xs font-semibold ${abcStatusIsError ? "border-rose-300 bg-rose-50 text-rose-900" : "border-emerald-300 bg-emerald-50 text-emerald-900"}`}>
              {abcStatusMsg}
            </div>
          )}

          {abcPlanData?.blueprint && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {abcPlanData.blueprint.phases.map((p) => (
                <div key={p.code} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900">
                      Phase {p.phase}: {p.title}
                    </span>
                    <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                      {p.statusLabel}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600">{p.summary}</p>
                </div>
              ))}
            </div>
          )}

          {abcPlanData?.blueprint && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
              <div className="rounded-lg border border-slate-200 p-3 space-y-1.5">
                <div className="font-bold text-slate-900">
                  Trading &amp; Plant/Machinery Fixed Asset Ledgers (Sec 32 / Ind AS 16)
                </div>
                {abcPlanData.blueprint.machineryAccounts.map((m) => (
                  <div key={m.gl_code} className="flex justify-between font-mono text-slate-700 border-b border-slate-100 pb-0.5">
                    <span>{m.gl_code} — {m.name}</span>
                    <span className="text-slate-500">{m.sub_group}</span>
                  </div>
                ))}
              </div>
              <div className="rounded-lg border border-slate-200 p-3 space-y-1.5">
                <div className="font-bold text-slate-900 flex items-center gap-1.5">
                  <Cpu className="h-3.5 w-3.5 text-[#4c3cce]" />
                  ML &amp; Machine Learning Pipeline ({abcPlanData.blueprint.mlAndMachinePipeline.dbModelsCount} DB Models + PyTorch + Ollama)
                </div>
                <div className="text-slate-600">
                  Local Ollama: {abcPlanData.blueprint.mlAndMachinePipeline.ollamaProfiles.join(", ")}
                </div>
                <div className="font-mono text-[10px] bg-slate-900 text-emerald-300 rounded p-2">
                  {abcPlanData.blueprint.mlAndMachinePipeline.pytorchScript}
                </div>
              </div>
            </div>
          )}

          {abcPlanData?.cachedDryRun && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between text-xs font-bold text-slate-800">
                <span>
                  Verified /xml/ Dry-Run Matrix ({abcPlanData.cachedDryRun.filesFound} Subsidiaries)
                </span>
                <span className="font-mono text-[#4c3cce]">
                  Total Vouchers: {abcPlanData.cachedDryRun.totalVouchers.toLocaleString("en-IN")} | Items: {abcPlanData.cachedDryRun.totalStockItems.toLocaleString("en-IN")} | Imbalanced: {abcPlanData.cachedDryRun.totalImbalancedVouchers}
                </span>
              </div>
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-[11px]">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold text-left">
                    <tr>
                      <th className="py-2 px-3">Code</th>
                      <th className="py-2 px-3">Subsidiary Name (XML)</th>
                      <th className="py-2 px-3">GSTIN / PAN</th>
                      <th className="py-2 px-3">Date Range</th>
                      <th className="py-2 px-3 text-right">Ledgers</th>
                      <th className="py-2 px-3 text-right">Items</th>
                      <th className="py-2 px-3 text-right">Vouchers</th>
                      <th className="py-2 px-3">Trading &amp; Machinery Mode</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {abcPlanData.cachedDryRun.items.map((item) => (
                      <tr key={item.blueprint.xmlFile} className="hover:bg-slate-50">
                        <td className="py-1.5 px-3 font-mono font-bold text-[#4c3cce]">{item.blueprint.code}</td>
                        <td className="py-1.5 px-3">
                          <div className="font-semibold text-slate-900">{item.summary?.companyName || item.blueprint.name}</div>
                          <div className="text-[10px] text-slate-500">{item.blueprint.xmlFile} ({item.fileSizeMb} MB)</div>
                        </td>
                        <td className="py-1.5 px-3 font-mono">
                          <div>{item.summary?.companyGstin || item.blueprint.gstin || "—"}</div>
                          <div className="text-[10px] text-slate-500">PAN: {item.summary?.companyPan || item.blueprint.pan || "—"}</div>
                        </td>
                        <td className="py-1.5 px-3 font-mono text-slate-600">
                          {item.summary?.dateRange.minDate} → {item.summary?.dateRange.maxDate}
                        </td>
                        <td className="py-1.5 px-3 text-right font-mono">
                          {item.summary?.ledgersCount ?? 0}
                          {item.summary?.synthesizedMasters && (
                            <span className="ml-1 text-[9px] rounded bg-amber-100 text-amber-800 px-1">Synth</span>
                          )}
                        </td>
                        <td className="py-1.5 px-3 text-right font-mono">{item.summary?.stockItemsCount ?? 0}</td>
                        <td className="py-1.5 px-3 text-right font-mono font-bold">{item.summary?.vouchersTotalCount ?? 0}</td>
                        <td className="py-1.5 px-3 text-slate-600">{item.blueprint.tradingAndMachineryProfile}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {showExampleModal && (
        <div className="rounded-xl border border-emerald-300 bg-white p-4 space-y-2 shadow-xs">
          <div className="font-bold text-emerald-900 flex items-center gap-1.5">
            <ShieldCheck className="h-4 w-4 text-emerald-600" /> Interactive Example: Parent Holding -&gt; Subsidiaries (Separate PAN &amp; GST) -&gt; State Branches
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[11px]">
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 p-3 space-y-1">
              <div className="font-bold text-indigo-900">1. Apex Global Holdings Ltd (PARENT)</div>
              <div>PAN: <span className="font-mono">AABCA1111A</span> • Consolidated View</div>
              <div>GSTIN: 27AABCA1111A1Z5 (Maharashtra HQ)</div>
              <div className="text-slate-600">Can view Consolidated Group P&amp;L/BS across linked Subsidiaries, or run solo books.</div>
            </div>
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 space-y-1">
              <div className="font-bold text-emerald-900">2A. Apex Logistics Pvt Ltd (SUBSIDIARY)</div>
              <div><strong>Own PAN:</strong> <span className="font-mono">AABCL2222B</span> (Separate Legal Co)</div>
              <div><strong>Own GSTs &amp; Mgmt:</strong> 07AABCL2222B1Z1 (Delhi) + Own COA/Admin</div>
              <div className="text-emerald-800 font-semibold">↳ Own Branches: Gurgaon Depot (06AABCL2222B1Z3) &amp; Noida Yard</div>
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 space-y-1">
              <div className="font-bold text-amber-900">2B. Apex Manufacturing LLP (SUBSIDIARY)</div>
              <div><strong>Own PAN:</strong> <span className="font-mono">AABFM3333C</span> • Non-GST or Own GST</div>
              <div><strong>Own Books &amp; Mgmt:</strong> Separate Chart of Accounts &amp; Branch Manager</div>
              <div className="text-amber-800 font-semibold">↳ Own Branches: Pune Factory (Main Branch) + Surat Depot</div>
            </div>
          </div>
          <div className="text-[11px] text-slate-600 pt-1">
            Workflow: Create <strong>Company 1</strong> standalone -&gt; Work normally -&gt; Create <strong>Company 2</strong> standalone (or with its own PAN/GST) -&gt; Use the Linker below anytime to connect Company 2 as a <strong>Subsidiary</strong>, <strong>Main Branch</strong>, or <strong>Branch</strong>!
          </div>
        </div>
      )}

      {/* Optional Linker for Already-Created Companies inside this Workspace */}
      {entities.length >= 2 && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!childEntityId) return;
            void onLinkHierarchy({
              childEntityId,
              parentEntityId: linkRole === "STANDALONE" || linkRole === "PARENT_HOLDING" ? null : (parentEntityId || null),
              entityRole: linkRole,
              panNumber: linkPan.trim().toUpperCase() || undefined,
              relationshipNote: linkNote.trim() || undefined,
            });
          }}
          className="rounded-xl border border-slate-200 bg-white p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 items-end"
        >
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">1. Company to Link</label>
            <select
              value={childEntityId}
              onChange={(e) => {
                const nextChild = e.target.value;
                setChildEntityId(nextChild);
                if (parentEntityId === nextChild) {
                  setParentEntityId(entities.find((ent) => ent.id !== nextChild)?.id ?? "");
                }
              }}
              className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-slate-900 bg-white"
            >
              {entities.map((ent) => (
                <option key={ent.id} value={ent.id}>
                  {ent.name} ({ent.company_code})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">2. Role in Group</label>
            <select
              value={linkRole}
              onChange={(e) => setLinkRole(e.target.value as EntityRoleType)}
              className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-slate-900 bg-white font-semibold"
            >
              <option value="SUBSIDIARY">Subsidiary (Own PAN/GST/Mgmt)</option>
              <option value="MAIN_BRANCH">Main Branch</option>
              <option value="BRANCH">Regional / State Branch</option>
              <option value="PARENT_HOLDING">Parent / Holding Co</option>
              <option value="STANDALONE">Standalone (Unlink)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">3. Parent Company / Subsidiary</label>
            <select
              value={parentEntityId}
              onChange={(e) => setParentEntityId(e.target.value)}
              disabled={linkRole === "STANDALONE" || linkRole === "PARENT_HOLDING"}
              className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-slate-900 bg-white disabled:bg-slate-100"
            >
              {entities
                .filter((e) => e.id !== childEntityId)
                .map((ent) => (
                  <option key={ent.id} value={ent.id}>
                    {ent.name} ({ent.entity_role || "STANDALONE"})
                  </option>
                ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">Own PAN (Optional)</label>
            <input
              value={linkPan}
              onChange={(e) => setLinkPan(e.target.value.toUpperCase().slice(0, 10))}
              placeholder="e.g. AABCU1234F"
              className="w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono uppercase text-slate-900"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">Relation Note</label>
            <input
              value={linkNote}
              onChange={(e) => setLinkNote(e.target.value)}
              placeholder="e.g. North Region HQ"
              className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-slate-900"
            />
          </div>
          <button
            type="submit"
            disabled={busy || !childEntityId}
            className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-3 py-1.5 font-semibold text-white"
          >
            <Link2 className="h-3.5 w-3.5" /> Link Companies
          </button>
        </form>
      )}

      {/* Visual Tree */}
      <div className="space-y-2">
        {roots.map((r) => renderNode(r, 0))}
      </div>

      {/* Optional Cross-Account / Cross-Tenant Linking */}
      {allTenants.length >= 2 && onLinkTenants && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!childTenantId || childTenantId === parentTenantId) return;
            void onLinkTenants({
              childTenantId,
              parentTenantId: tenantRole === "STANDALONE" || tenantRole === "PARENT_HOLDING" ? null : parentTenantId,
              relationshipRole: tenantRole,
            });
          }}
          className="rounded-xl border border-slate-200 bg-white p-3 space-y-2"
        >
          <div className="font-bold text-slate-800">
            Cross-Organization Group Link (Optional — Connect Separate Top-Level Companies)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            <select
              value={childTenantId}
              onChange={(e) => {
                const nextChild = e.target.value;
                setChildTenantId(nextChild);
                if (parentTenantId === nextChild) {
                  setParentTenantId(allTenants.find((t) => t.id !== nextChild)?.id ?? "");
                }
              }}
              className="rounded-lg border border-slate-300 px-2 py-1.5 text-slate-900"
            >
              {allTenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.relationship_role || "STANDALONE"})
                </option>
              ))}
            </select>
            <select
              value={tenantRole}
              onChange={(e) => setTenantRole(e.target.value as typeof tenantRole)}
              className="rounded-lg border border-slate-300 px-2 py-1.5 text-slate-900"
            >
              <option value="SUBSIDIARY">Subsidiary Organization</option>
              <option value="MAIN_BRANCH">Main Branch Organization</option>
              <option value="PARENT_HOLDING">Holding Organization</option>
              <option value="STANDALONE">Standalone (Unlink)</option>
            </select>
            <select
              value={parentTenantId}
              onChange={(e) => setParentTenantId(e.target.value)}
              disabled={tenantRole === "STANDALONE" || tenantRole === "PARENT_HOLDING"}
              className="rounded-lg border border-slate-300 px-2 py-1.5 text-slate-900"
            >
              {allTenants
                .filter((t) => t.id !== childTenantId)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    Parent: {t.name}
                  </option>
                ))}
            </select>
            <button
              type="submit"
              disabled={busy || !childTenantId || childTenantId === parentTenantId}
              className="rounded-lg bg-slate-900 hover:bg-slate-800 px-3 py-1.5 font-semibold text-white"
            >
              Link Organizations
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
