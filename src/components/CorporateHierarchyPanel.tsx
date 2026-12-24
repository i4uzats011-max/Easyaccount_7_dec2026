"use client";

import { useState } from "react";
import { Building2, Eye, GitBranch, Link2, ShieldCheck, Unlink, Users } from "lucide-react";
import type { Entity, Tenant, TenantMember } from "@/db/schema";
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
            <GitBranch className="h-4 w-4 text-[#4c3cce]" />
            Optional Corporate Architecture: Independent ↔ Holding ↔ Subsidiaries (Own PAN / GST / Books / Mgmt) ↔ Branches
          </h3>
          <p className="text-[11px] text-slate-600">
            Every company works standalone by default. Optionally link any company after creation as a Subsidiary, Main Branch, or Regional Branch.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowExampleModal((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-white hover:bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]"
        >
          <Eye className="h-3.5 w-3.5" />
          {showExampleModal ? "Hide Live Structure Example" : "See Live Linking Example"}
        </button>
      </div>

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
          className="rounded-xl border border-slate-200 bg-white p-3 grid grid-cols-1 sm:grid-cols-6 gap-2 items-end"
        >
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">1. Company to Link</label>
            <select
              value={childEntityId}
              onChange={(e) => setChildEntityId(e.target.value)}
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
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <select
              value={childTenantId}
              onChange={(e) => setChildTenantId(e.target.value)}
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
