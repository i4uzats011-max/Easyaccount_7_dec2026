"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Eye, EyeOff, KeyRound, Pencil, RefreshCw, Shield, Trash2, UserPlus, X } from "lucide-react";
import type { Entity } from "@/db/schema";
import {
  buildPresetPermissions,
  PERMISSION_FIELDS,
  type AccessPreset,
  type GranularPermissions,
} from "@/lib/rbac-permissions";

interface ManagedUser {
  id: string;
  userId: string | null;
  email: string;
  displayName: string;
  role: string;
  entityId: string | null;
  isOwner: boolean;
  createdAt?: string;
  permissions: GranularPermissions;
}

const PRESETS: Array<{ id: AccessPreset; label: string; desc: string; cls: string }> = [
  { id: "FULL", label: "Full Rights", desc: "Admin, Delete, All Reports", cls: "border-emerald-300 bg-emerald-50 text-emerald-900" },
  { id: "ENTRY_POST", label: "Entry + Post", desc: "Enter, Post, Alter & Reports", cls: "border-indigo-300 bg-indigo-50 text-indigo-900" },
  { id: "ENTRY_ONLY", label: "Entry Only", desc: "Billing/Data Entry Only", cls: "border-amber-300 bg-amber-50 text-amber-900" },
  { id: "VIEW_ONLY", label: "View Only", desc: "Read-Only + BS / P&L / CF", cls: "border-sky-300 bg-sky-50 text-sky-900" },
];

function generateTempPassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789@#$";
  let out = "Ea#";
  for (let i = 0; i < 9; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export function UserAccessManagerCard({
  tenantId,
  entities,
  canManage,
  onStatus,
  onError,
}: {
  tenantId: string;
  entities: Entity[];
  canManage: boolean;
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [members, setMembers] = useState<ManagedUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  // Create form state
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [entityId, setEntityId] = useState("");
  const [preset, setPreset] = useState<AccessPreset>("ENTRY_ONLY");
  const [perms, setPerms] = useState<GranularPermissions>(() => buildPresetPermissions("ENTRY_ONLY", null));

  // Inline Edit Rights state
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editPreset, setEditPreset] = useState<AccessPreset>("VIEW_ONLY");
  const [editEntityId, setEditEntityId] = useState("");
  const [editPerms, setEditPerms] = useState<GranularPermissions>(() => buildPresetPermissions("VIEW_ONLY", null));

  const loadUsers = useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/accounting/users?tenantId=${encodeURIComponent(tenantId)}`, { cache: "no-store" });
      const j = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(j.members)) setMembers(j.members);
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  function applyPreset(next: AccessPreset) {
    setPreset(next);
    setPerms(buildPresetPermissions(next, entityId || null));
  }

  function togglePerm(key: keyof Omit<GranularPermissions, "entityId" | "preset">) {
    setPreset("CUSTOM");
    setPerms((p) => ({ ...p, preset: "CUSTOM", [key]: !p[key] }));
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || !displayName.trim() || password.length < 8) {
      onError("Enter Name, valid Login Email ID, and Password (min 8 chars).");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          email: email.trim().toLowerCase(),
          displayName: displayName.trim(),
          password,
          entityId: entityId || null,
          preset,
          permissions: {
            canCreate: perms.canCreate,
            canPost: perms.canPost,
            canAlter: perms.canAlter,
            canDelete: perms.canDelete,
            canViewConsolidated: perms.canViewConsolidated,
            canViewBalanceSheet: perms.canViewBalanceSheet,
            canViewPnl: perms.canViewPnl,
            canViewCashFlow: perms.canViewCashFlow,
            canViewGst: perms.canViewGst,
            canViewTds: perms.canViewTds,
            canViewAuditLog: perms.canViewAuditLog,
            canManageUsers: perms.canManageUsers,
          },
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Failed to create user login");
      onStatus(String(j.message || `Successful: User ${email} created with rights!`));
      setDisplayName("");
      setEmail("");
      setPassword("");
      await loadUsers();
    } catch (err) {
      onError(err instanceof Error ? err.message : "User creation failed");
    } finally {
      setBusy(false);
    }
  }

  function startEditMember(m: ManagedUser) {
    setEditingMemberId(m.id);
    setEditPreset(m.permissions.preset);
    setEditEntityId(m.entityId || "");
    setEditPerms({ ...m.permissions });
  }

  async function saveEditMember(memberId: string, memberEmail: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          memberId,
          entityId: editEntityId || null,
          preset: editPreset,
          permissions: {
            canCreate: editPerms.canCreate,
            canPost: editPerms.canPost,
            canAlter: editPerms.canAlter,
            canDelete: editPerms.canDelete,
            canViewConsolidated: editPerms.canViewConsolidated,
            canViewBalanceSheet: editPerms.canViewBalanceSheet,
            canViewPnl: editPerms.canViewPnl,
            canViewCashFlow: editPerms.canViewCashFlow,
            canViewGst: editPerms.canViewGst,
            canViewTds: editPerms.canViewTds,
            canViewAuditLog: editPerms.canViewAuditLog,
            canManageUsers: editPerms.canManageUsers,
          },
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Failed to update rights");
      setEditingMemberId(null);
      onStatus(`Successful: Updated rights for ${memberEmail}`);
      await loadUsers();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed updating rights");
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke(memberId: string, memberEmail: string) {
    if (!window.confirm(`Revoke ERP access for ${memberEmail}? Their Edit Log & Deletion History will stay permanently saved.`)) return;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/accounting/users?tenantId=${encodeURIComponent(tenantId)}&memberId=${encodeURIComponent(memberId)}`,
        { method: "DELETE" }
      );
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Revoke failed");
      onStatus(`Successful: Revoked access for ${memberEmail} (history preserved).`);
      await loadUsers();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Revoke failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Shield className="h-4 w-4 text-[#4c3cce]" />
            Multi-User Login IDs, Passwords &amp; Granular Rights (RBAC)
          </h3>
          <p className="text-[11px] text-slate-500">
            Create individual Login IDs &amp; passwords with exact rights: <strong>Full Rights</strong>, <strong>Entry</strong>, <strong>View Only</strong>, and toggle <strong>Balance Sheet / P&amp;L / Cash Flow / Delete / Edit Log</strong> per user. Every edit &amp; delete is logged under their ID forever!
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadUsers()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 px-2.5 py-1.5 font-semibold text-slate-700"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
        </button>
      </div>

      {canManage ? (
        <form onSubmit={handleCreateUser} className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-3">
          <div className="font-bold text-indigo-950 flex items-center gap-1.5">
            <UserPlus className="h-3.5 w-3.5" /> Create New User Login ID &amp; Password
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <input
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Staff Full Name (e.g. Rohan)"
              className="rounded-lg border border-slate-300 bg-white px-3 py-2"
            />
            <input
              required
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Login ID / Email (e.g. rohan@co.in)"
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono"
            />
            <div className="flex items-center gap-1">
              <div className="relative flex-1">
                <input
                  required
                  minLength={8}
                  type={showPw ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password (min 8 chars)"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 pr-8 font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowPw((s) => !s)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  aria-label="Toggle password visibility"
                >
                  {showPw ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <button
                type="button"
                title="Generate strong password"
                onClick={() => {
                  setPassword(generateTempPassword());
                  setShowPw(true);
                }}
                className="shrink-0 rounded-lg border border-indigo-300 bg-white hover:bg-indigo-50 px-2 py-2 text-[#4c3cce]"
              >
                <KeyRound className="h-3.5 w-3.5" />
              </button>
            </div>
            <select
              value={entityId}
              onChange={(e) => setEntityId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2"
            >
              <option value="">All Companies (Master Scope)</option>
              {entities.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.company_code} — {e.name}
                </option>
              ))}
            </select>
          </div>

          {/* One-Click Presets */}
          <div className="space-y-1.5">
            <div className="text-[10.5px] font-bold uppercase text-slate-600">Access Preset:</div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyPreset(p.id)}
                  className={`rounded-lg border px-2.5 py-2 text-left transition ${
                    preset === p.id
                      ? `${p.cls} ring-2 ring-[#4c3cce] font-bold`
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <div className="text-[11px] font-bold">{p.label}</div>
                  <div className="text-[10px] opacity-80">{p.desc}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Granular Rights Checkboxes */}
          <div className="space-y-1.5">
            <div className="text-[10.5px] font-bold uppercase text-slate-600">
              Individual Rights {preset === "CUSTOM" ? "(Custom)" : `(${preset})`}:
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-1.5">
              {PERMISSION_FIELDS.map((pf) => (
                <label
                  key={pf.key}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 cursor-pointer select-none transition ${
                    perms[pf.key]
                      ? "border-emerald-300 bg-emerald-50 text-emerald-950 font-semibold"
                      : "border-slate-200 bg-white text-slate-500"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={Boolean(perms[pf.key])}
                    onChange={() => togglePerm(pf.key)}
                    className="accent-[#4c3cce]"
                  />
                  <span>{pf.label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[10.5px] text-slate-600">
              Staff signs in at <code className="rounded bg-white px-1 border border-slate-200">/auth/sign-in</code> using this Email ID &amp; Password.
            </span>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] disabled:opacity-60 px-4 py-2 font-bold text-white shadow-sm"
            >
              <UserPlus className="h-3.5 w-3.5" />
              {busy ? "Creating..." : "Create Login ID & Save Rights"}
            </button>
          </div>
        </form>
      ) : (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
          Read-only view — only Master Admin / User Manager can create or edit user login IDs &amp; rights.
        </div>
      )}

      {/* Existing Users List w/ Inline Rights Editor */}
      <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 overflow-hidden">
        {members.length === 0 ? (
          <div className="p-4 text-center text-slate-500">
            No extra staff login IDs created yet. Workspace owner always has Full Rights.
          </div>
        ) : (
          members.map((m) => {
            const scopedEnt = m.entityId ? entities.find((e) => e.id === m.entityId) : null;
            const isEditing = editingMemberId === m.id;
            return (
              <div key={m.id} className="p-3 bg-white hover:bg-slate-50/60 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-slate-900">{m.displayName}</span>
                    <span className="font-mono text-[11px] text-[#4c3cce]">{m.email}</span>
                    <span className="rounded bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[10px] font-bold text-indigo-800">
                      {m.permissions.preset} • {m.role}
                    </span>
                    <span className="text-[10.5px] text-slate-500">
                      {scopedEnt ? `${scopedEnt.company_code} — ${scopedEnt.name}` : "All Companies"}
                    </span>
                    {m.isOwner && (
                      <span className="rounded bg-emerald-100 border border-emerald-300 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                        Primary Owner
                      </span>
                    )}
                  </div>
                  {canManage && !m.isOwner && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => (isEditing ? setEditingMemberId(null) : startEditMember(m))}
                        className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 text-[10.5px] font-semibold text-[#4c3cce]"
                      >
                        {isEditing ? <X className="h-3 w-3" /> : <Pencil className="h-3 w-3" />}
                        {isEditing ? "Cancel" : "Edit Rights"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRevoke(m.id, m.email)}
                        className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white hover:bg-rose-50 px-2.5 py-1 text-[10.5px] font-semibold text-rose-700"
                      >
                        <Trash2 className="h-3 w-3" /> Revoke
                      </button>
                    </div>
                  )}
                </div>

                {/* Permission Chips Summary */}
                {!isEditing && (
                  <div className="flex flex-wrap gap-1">
                    {PERMISSION_FIELDS.map((pf) => (
                      <span
                        key={pf.key}
                        className={`rounded px-1.5 py-0.5 text-[9.5px] font-semibold border ${
                          m.permissions[pf.key]
                            ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                            : "bg-slate-100 border-slate-200 text-slate-400 line-through"
                        }`}
                      >
                        {m.permissions[pf.key] ? "✓" : "✕"} {pf.short}
                      </span>
                    ))}
                  </div>
                )}

                {/* Inline Rights Editor */}
                {isEditing && (
                  <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {PRESETS.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setEditPreset(p.id);
                            setEditPerms(buildPresetPermissions(p.id, editEntityId || null));
                          }}
                          className={`rounded border px-2 py-1 text-[10px] font-bold ${
                            editPreset === p.id ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white border-slate-300 text-slate-700"
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                      <select
                        value={editEntityId}
                        onChange={(e) => setEditEntityId(e.target.value)}
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-[10.5px]"
                      >
                        <option value="">All Companies</option>
                        {entities.map((e) => (
                          <option key={e.id} value={e.id}>
                            {e.company_code} — {e.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-1.5">
                      {PERMISSION_FIELDS.map((pf) => (
                        <label key={pf.key} className="inline-flex items-center gap-1.5 rounded border border-slate-200 bg-white px-2 py-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(editPerms[pf.key])}
                            onChange={() => {
                              setEditPreset("CUSTOM");
                              setEditPerms((prev) => ({ ...prev, preset: "CUSTOM", [pf.key]: !prev[pf.key] }));
                            }}
                            className="accent-[#4c3cce]"
                          />
                          <span>{pf.short}</span>
                        </label>
                      ))}
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void saveEditMember(m.id, m.email)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 font-bold text-white"
                      >
                        <Check className="h-3.5 w-3.5" /> Save Updated Rights
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
