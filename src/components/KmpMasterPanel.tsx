"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Download, History, Pencil, PieChart, Plus, ShieldCheck, Trash2, UserCheck, X } from "lucide-react";
import type { Entity, EntityShareholder, KeyManagerialPerson, ShareholdingPatternHistory } from "@/db/schema";
import { buildSafeCsv } from "@/lib/csv-safe";

const DESIGNATIONS = [
  "Managing Director",
  "Whole-Time Director",
  "Director",
  "Independent Director",
  "CEO",
  "CFO",
  "Company Secretary",
  "Designated Partner",
  "Partner",
  "Proprietor",
  "Key Managerial Person",
];

const HOLDER_TYPES = ["INDIVIDUAL", "PROMOTER", "BODY_CORPORATE", "LLP", "HUF", "NRI", "INSTITUTION"] as const;
const SHARE_EVENTS = ["INITIAL", "ALLOTMENT", "TRANSFER_IN", "TRANSFER_OUT", "BUYBACK", "BONUS", "SPLIT", "ADJUSTMENT"] as const;

function emptyKmpForm(entityId: string) {
  return {
    id: "",
    entityId,
    fullName: "",
    designation: "Director",
    dinDpin: "",
    pan: "",
    email: "",
    mobile: "",
    dateOfAppointment: "",
    dateOfCessation: "",
    dscExpiryDate: "",
    dir3KycStatus: "PENDING" as "PENDING" | "FILED" | "DEACTIVATED" | "NOT_APPLICABLE",
    dir3KycFy: "2026-27",
    mcaProfileStatus: "ACTIVE" as "ACTIVE" | "DISQUALIFIED" | "RESIGNED" | "RETIRED",
    shareholdingPct: "0",
    isAuthorizedSignatory: true,
    isRelatedParty: true,
    address: "",
    notes: "",
  };
}

function emptyShForm(entityId: string) {
  return {
    id: "",
    entityId,
    holderName: "",
    holderType: "PROMOTER" as (typeof HOLDER_TYPES)[number],
    folioNo: "",
    pan: "",
    cinLlpin: "",
    email: "",
    mobile: "",
    shareClass: "EQUITY" as "EQUITY" | "PREFERENCE",
    sharesHeld: "1000",
    faceValue: "10",
    isPromoter: true,
    effectiveFrom: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
    eventType: "INITIAL" as (typeof SHARE_EVENTS)[number],
    transferRefNo: "",
    notes: "",
  };
}

function triggerCsv(filename: string, headers: string[], bodyRows: Array<Array<string | number>>) {
  const csv = buildSafeCsv(headers, bodyRows);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function KmpMasterPanel({
  tenantId,
  entities,
  selectedEntityId,
  onStatus,
  onError,
}: {
  tenantId: string;
  entities: Entity[];
  selectedEntityId: string;
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<"kmp" | "shareholders" | "history">("kmp");
  const [rows, setRows] = useState<KeyManagerialPerson[]>([]);
  const [shareholders, setShareholders] = useState<EntityShareholder[]>([]);
  const [shHistory, setShHistory] = useState<ShareholdingPatternHistory[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showKmpForm, setShowKmpForm] = useState(false);
  const [showShForm, setShowShForm] = useState(false);

  const defaultEnt = selectedEntityId !== "ALL" ? selectedEntityId : entities[0]?.id || "";
  const [form, setForm] = useState(() => emptyKmpForm(defaultEnt));
  const [shForm, setShForm] = useState(() => emptyShForm(defaultEnt));

  const loadAll = useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    try {
      const sp = new URLSearchParams({ tenantId });
      if (selectedEntityId && selectedEntityId !== "ALL") sp.set("entityId", selectedEntityId);
      const [kRes, sRes] = await Promise.all([
        fetch(`/api/accounting/kmp?${sp.toString()}`, { cache: "no-store" }),
        fetch(`/api/accounting/shareholders?${sp.toString()}`, { cache: "no-store" }),
      ]);
      const [kj, sj] = await Promise.all([kRes.json().catch(() => ({})), sRes.json().catch(() => ({}))]);
      if (kRes.ok && Array.isArray(kj.records)) setRows(kj.records);
      if (sRes.ok) {
        if (Array.isArray(sj.shareholders)) setShareholders(sj.shareholders);
        if (Array.isArray(sj.history)) setShHistory(sj.history);
      }
    } finally {
      setLoading(false);
    }
  }, [tenantId, selectedEntityId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const entityMap = new Map(entities.map((e) => [e.id, e]));
  const todayIso = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const in30Days = new Date(Date.now() + (330 * 60 + 30 * 86400) * 1000).toISOString().slice(0, 10);

  const pendingKycCount = rows.filter((r) => r.mca_profile_status === "ACTIVE" && (r.dir3_kyc_status === "PENDING" || r.dir3_kyc_status === "DEACTIVATED")).length;
  const expiringDscCount = rows.filter((r) => r.mca_profile_status === "ACTIVE" && r.dsc_expiry_date && r.dsc_expiry_date <= in30Days).length;

  const totalEquityShares = shareholders
    .filter((s) => s.share_class === "EQUITY")
    .reduce((sum, s) => sum + Number(s.shares_held || 0), 0);
  const totalPaidUp = shareholders.reduce((sum, s) => sum + Number(s.paid_up_value || 0), 0);
  const promoterPct = shareholders
    .filter((s) => s.share_class === "EQUITY" && s.is_promoter)
    .reduce((sum, s) => sum + Number(s.shareholding_pct || 0), 0);

  async function handleSaveKmp(e: React.FormEvent) {
    e.preventDefault();
    if (!form.fullName.trim()) {
      onError("Enter KMP / Director Full Name.");
      return;
    }
    setBusy(true);
    try {
      const isEdit = Boolean(form.id);
      const res = await fetch("/api/accounting/kmp", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          ...(isEdit ? { id: form.id } : {}),
          entityId: form.entityId || null,
          fullName: form.fullName.trim(),
          designation: form.designation,
          dinDpin: form.dinDpin.trim(),
          pan: form.pan.trim().toUpperCase(),
          email: form.email.trim(),
          mobile: form.mobile.trim(),
          dateOfAppointment: form.dateOfAppointment,
          dateOfCessation: form.dateOfCessation,
          dscExpiryDate: form.dscExpiryDate,
          dir3KycStatus: form.dir3KycStatus,
          dir3KycFy: form.dir3KycFy.trim(),
          mcaProfileStatus: form.mcaProfileStatus,
          shareholdingPct: Number(form.shareholdingPct || 0),
          isAuthorizedSignatory: form.isAuthorizedSignatory,
          isRelatedParty: form.isRelatedParty,
          address: form.address.trim(),
          notes: form.notes.trim(),
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j?.ok) {
        onError(String(j?.error || "Failed to save KMP profile."));
        return;
      }
      onStatus(isEdit ? `Updated KMP "${form.fullName}".` : `Created KMP "${form.fullName}".`);
      setShowKmpForm(false);
      setForm(emptyKmpForm(defaultEnt));
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteKmp(row: KeyManagerialPerson) {
    if (!window.confirm(`Delete KMP "${row.full_name}" (logged permanently in Edit Log)?`)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/accounting/kmp?tenantId=${encodeURIComponent(tenantId)}&id=${encodeURIComponent(row.id)}`, { method: "DELETE" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j?.ok) {
        onError(String(j?.error || "Failed to delete KMP."));
        return;
      }
      onStatus(`Deleted KMP "${row.full_name}" (preserved in Edit Log).`);
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveShareholder(e: React.FormEvent) {
    e.preventDefault();
    if (!shForm.entityId || !shForm.holderName.trim()) {
      onError("Select Company and enter Shareholder Name.");
      return;
    }
    setBusy(true);
    try {
      const isEdit = Boolean(shForm.id);
      const res = await fetch("/api/accounting/shareholders", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          ...(isEdit ? { id: shForm.id } : {}),
          entityId: shForm.entityId,
          holderName: shForm.holderName.trim(),
          holderType: shForm.holderType,
          folioNo: shForm.folioNo.trim(),
          pan: shForm.pan.trim().toUpperCase(),
          cinLlpin: shForm.cinLlpin.trim().toUpperCase(),
          email: shForm.email.trim(),
          mobile: shForm.mobile.trim(),
          shareClass: shForm.shareClass,
          sharesHeld: Math.max(0, Number(shForm.sharesHeld || 0)),
          faceValue: Math.max(0, Number(shForm.faceValue || 10)),
          isPromoter: shForm.isPromoter,
          effectiveFrom: shForm.effectiveFrom,
          eventType: shForm.eventType,
          transferRefNo: shForm.transferRefNo.trim(),
          notes: shForm.notes.trim(),
          changeRemarks: shForm.notes.trim(),
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j?.ok) {
        onError(String(j?.error || "Failed to save shareholder."));
        return;
      }
      onStatus(
        isEdit
          ? `Updated shareholding for "${shForm.holderName}" (change recorded in History & % auto-recalculated).`
          : `Added shareholder "${shForm.holderName}" (pattern % auto-recalculated).`
      );
      setShowShForm(false);
      setShForm(emptyShForm(defaultEnt));
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteShareholder(s: EntityShareholder) {
    if (!window.confirm(`Remove shareholder "${s.holder_name}"? Removal is recorded permanently in Shareholding History.`)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/accounting/shareholders?tenantId=${encodeURIComponent(tenantId)}&id=${encodeURIComponent(s.id)}`, { method: "DELETE" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j?.ok) {
        onError(String(j?.error || "Failed to remove shareholder."));
        return;
      }
      onStatus(`Removed shareholder "${s.holder_name}" (history preserved).`);
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <UserCheck className="h-4 w-4 text-[#4c3cce]" />
            MCA Corporate Master — KMP / Directors, Shareholders &amp; Pattern History
          </h3>
          <p className="text-[11px] text-slate-500">
            DIN/DPIN, DIR-3 KYC, DSC Expiry, Share Register (MGT-7 / PAS-3) &amp; automatic time-stamped Shareholding Pattern changes.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["kmp", `KMP / Directors (${rows.length})`, UserCheck],
              ["shareholders", `Shareholders (${shareholders.length})`, PieChart],
              ["history", `Pattern History (${shHistory.length})`, History],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-semibold transition ${
                subTab === id
                  ? "border-[#4c3cce] bg-[#4c3cce] text-white"
                  : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
              }`}
            >
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>
      </div>

      {/* ================= TAB 1: KMP / DIRECTORS ================= */}
      {subTab === "kmp" && (
        <div className="space-y-3">
          {(pendingKycCount > 0 || expiringDscCount > 0) && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 flex flex-wrap items-center gap-2 text-[11px] text-amber-950">
              <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0" />
              <span>
                MCA Alerts:{" "}
                {pendingKycCount > 0 && <strong>{pendingKycCount} DIR-3 KYC Pending/Deactivated (due 30 Sep)</strong>}
                {pendingKycCount > 0 && expiringDscCount > 0 && " • "}
                {expiringDscCount > 0 && <strong>{expiringDscCount} DSC Expiring / Expired within 30 days</strong>}
              </span>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() =>
                triggerCsv(
                  "kmp-mca-master.csv",
                  ["Company", "Full Name", "Designation", "DIN/DPIN", "PAN", "Email", "Mobile", "Appointed", "Cessation", "DSC Expiry", "DIR-3 KYC", "KYC FY", "MCA Status", "Share %", "Signatory", "Related Party"],
                  rows.map((r) => [
                    r.entity_id ? entityMap.get(r.entity_id)?.company_code || "" : "GROUP",
                    r.full_name, r.designation, r.din_dpin, r.pan, r.email, r.mobile,
                    r.date_of_appointment, r.date_of_cessation, r.dsc_expiry_date,
                    r.dir3_kyc_status, r.dir3_kyc_fy, r.mca_profile_status,
                    Number(r.shareholding_pct || 0).toFixed(2),
                    r.is_authorized_signatory ? "YES" : "NO",
                    r.is_related_party ? "YES" : "NO",
                  ])
                )
              }
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" /> CSV
            </button>
            <button
              type="button"
              onClick={() => { setForm(emptyKmpForm(defaultEnt)); setShowKmpForm((v) => !v); }}
              className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white hover:bg-[#3f31b8]"
            >
              {showKmpForm ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              {showKmpForm ? "Close Form" : "Add KMP / Director"}
            </button>
          </div>

          {showKmpForm && (
            <form onSubmit={handleSaveKmp} className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-3">
              <div className="font-bold text-indigo-950">{form.id ? "Edit KMP / Director" : "New KMP / Director"}</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">Company</span>
                  <select value={form.entityId} onChange={(e) => setForm({ ...form, entityId: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                    <option value="">Group-Wide</option>
                    {entities.map((e) => <option key={e.id} value={e.id}>{e.company_code} — {e.name}</option>)}
                  </select>
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">Full Name *</span>
                  <input required value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">Designation</span>
                  <select value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                    {DESIGNATIONS.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">DIN / DPIN (8-digit)</span>
                  <input maxLength={8} value={form.dinDpin} onChange={(e) => setForm({ ...form, dinDpin: e.target.value.replace(/\D/g, "") })} placeholder="01234567" className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">PAN</span>
                  <input maxLength={10} value={form.pan} onChange={(e) => setForm({ ...form, pan: e.target.value.toUpperCase() })} placeholder="ABCDE1234F" className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">MCA Email</span>
                  <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">Mobile (DIR-3 OTP)</span>
                  <input value={form.mobile} onChange={(e) => setForm({ ...form, mobile: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">DSC Expiry</span>
                  <input type="date" value={form.dscExpiryDate} onChange={(e) => setForm({ ...form, dscExpiryDate: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">Appointed On</span>
                  <input type="date" value={form.dateOfAppointment} onChange={(e) => setForm({ ...form, dateOfAppointment: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">DIR-3 KYC</span>
                  <select value={form.dir3KycStatus} onChange={(e) => setForm({ ...form, dir3KycStatus: e.target.value as typeof form.dir3KycStatus })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                    <option value="PENDING">PENDING</option>
                    <option value="FILED">FILED</option>
                    <option value="DEACTIVATED">DEACTIVATED</option>
                    <option value="NOT_APPLICABLE">NOT APPLICABLE</option>
                  </select>
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">KYC FY</span>
                  <input value={form.dir3KycFy} onChange={(e) => setForm({ ...form, dir3KycFy: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">MCA Status</span>
                  <select value={form.mcaProfileStatus} onChange={(e) => setForm({ ...form, mcaProfileStatus: e.target.value as typeof form.mcaProfileStatus })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="DISQUALIFIED">DISQUALIFIED</option>
                    <option value="RESIGNED">RESIGNED</option>
                    <option value="RETIRED">RETIRED</option>
                  </select>
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-4 text-[11px] text-slate-700">
                  <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={form.isAuthorizedSignatory} onChange={(e) => setForm({ ...form, isAuthorizedSignatory: e.target.checked })} /> Authorized Signatory</label>
                  <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={form.isRelatedParty} onChange={(e) => setForm({ ...form, isRelatedParty: e.target.checked })} /> Related Party (Sec 2(76))</label>
                </div>
                <button type="submit" disabled={busy} className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50">
                  {busy ? "Saving..." : form.id ? "Update KMP" : "Save KMP"}
                </button>
              </div>
            </form>
          )}

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                <tr>
                  <th className="px-3 py-2">Company</th>
                  <th className="px-3 py-2">Name &amp; Designation</th>
                  <th className="px-3 py-2">DIN / PAN</th>
                  <th className="px-3 py-2">DIR-3 KYC</th>
                  <th className="px-3 py-2">DSC Expiry</th>
                  <th className="px-3 py-2">MCA Status</th>
                  <th className="px-3 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && rows.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-500">Loading...</td></tr>}
                {!loading && rows.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-500">No KMP / Directors added yet.</td></tr>}
                {rows.map((r) => {
                  const dscExp = r.dsc_expiry_date && r.dsc_expiry_date < todayIso;
                  const dscSoon = r.dsc_expiry_date && !dscExp && r.dsc_expiry_date <= in30Days;
                  return (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-mono text-[11px] font-semibold">{r.entity_id ? entityMap.get(r.entity_id)?.company_code || "—" : "GROUP"}</td>
                      <td className="px-3 py-2">
                        <div className="font-bold text-slate-900">{r.full_name}</div>
                        <div className="text-[10.5px] text-slate-500 flex flex-wrap gap-1.5 items-center">
                          <span>{r.designation}</span>
                          {r.is_authorized_signatory && <span className="inline-flex items-center gap-0.5 text-emerald-700 font-semibold"><ShieldCheck className="h-3 w-3" /> Signatory</span>}
                          {r.is_related_party && <span className="text-indigo-700 font-semibold">• RPT</span>}
                        </div>
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px]"><div>DIN: <strong>{r.din_dpin || "—"}</strong></div><div className="text-slate-500">PAN: {r.pan || "—"}</div></td>
                      <td className="px-3 py-2"><span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${r.dir3_kyc_status === "FILED" ? "bg-emerald-50 border-emerald-200 text-emerald-800" : r.dir3_kyc_status === "DEACTIVATED" ? "bg-rose-50 border-rose-200 text-rose-800" : "bg-amber-50 border-amber-200 text-amber-900"}`}>{r.dir3_kyc_status}</span></td>
                      <td className={`px-3 py-2 font-mono text-[11px] ${dscExp ? "text-rose-700 font-bold" : dscSoon ? "text-amber-800 font-bold" : "text-slate-700"}`}>{r.dsc_expiry_date || "—"}{dscExp ? " (EXP)" : dscSoon ? " (Soon)" : ""}</td>
                      <td className="px-3 py-2"><span className="rounded border bg-sky-50 border-sky-200 text-sky-900 px-1.5 py-0.5 text-[10px] font-bold">{r.mca_profile_status}</span></td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        <button type="button" onClick={() => { setForm({ id: r.id, entityId: r.entity_id || "", fullName: r.full_name, designation: r.designation, dinDpin: r.din_dpin || "", pan: r.pan || "", email: r.email || "", mobile: r.mobile || "", dateOfAppointment: r.date_of_appointment || "", dateOfCessation: r.date_of_cessation || "", dscExpiryDate: r.dsc_expiry_date || "", dir3KycStatus: (r.dir3_kyc_status as typeof form.dir3KycStatus) || "PENDING", dir3KycFy: r.dir3_kyc_fy || "2026-27", mcaProfileStatus: (r.mca_profile_status as typeof form.mcaProfileStatus) || "ACTIVE", shareholdingPct: String(Number(r.shareholding_pct || 0)), isAuthorizedSignatory: Boolean(r.is_authorized_signatory), isRelatedParty: Boolean(r.is_related_party), address: r.address || "", notes: r.notes || "" }); setShowKmpForm(true); }} className="rounded border border-slate-200 bg-white p-1 text-slate-700 hover:bg-indigo-50 mr-1"><Pencil className="h-3.5 w-3.5" /></button>
                        <button type="button" disabled={busy} onClick={() => void handleDeleteKmp(r)} className="rounded border border-rose-200 bg-white p-1 text-rose-700 hover:bg-rose-50"><Trash2 className="h-3.5 w-3.5" /></button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ================= TAB 2: SHAREHOLDERS LIST ================= */}
      {subTab === "shareholders" && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 px-3 py-2">
              <div className="text-[10px] font-bold uppercase text-indigo-700">Total Equity Shares</div>
              <div className="text-sm font-extrabold font-mono text-indigo-950">{totalEquityShares.toLocaleString("en-IN")}</div>
            </div>
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-2">
              <div className="text-[10px] font-bold uppercase text-emerald-700">Paid-Up Share Capital</div>
              <div className="text-sm font-extrabold font-mono text-emerald-950">₹{totalPaidUp.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</div>
            </div>
            <div className="rounded-lg border border-sky-200 bg-sky-50/50 px-3 py-2">
              <div className="text-[10px] font-bold uppercase text-sky-700">Promoter Holding</div>
              <div className="text-sm font-extrabold font-mono text-sky-950">{promoterPct.toFixed(2)}%</div>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() =>
                triggerCsv(
                  "shareholders-register.csv",
                  ["Company", "Holder Name", "Type", "Folio", "PAN", "CIN/LLPIN", "Class", "Shares", "Face Value", "Paid-Up", "Holding %", "Promoter", "Effective From"],
                  shareholders.map((s) => [
                    entityMap.get(s.entity_id)?.company_code || "",
                    s.holder_name, s.holder_type, s.folio_no, s.pan, s.cin_llpin,
                    s.share_class, s.shares_held, s.face_value, s.paid_up_value,
                    s.shareholding_pct, s.is_promoter ? "YES" : "NO", s.effective_from,
                  ])
                )
              }
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" /> CSV
            </button>
            <button
              type="button"
              onClick={() => { setShForm(emptyShForm(defaultEnt)); setShowShForm((v) => !v); }}
              className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white hover:bg-[#3f31b8]"
            >
              {showShForm ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              {showShForm ? "Close Form" : "Add Shareholder / Allotment"}
            </button>
          </div>

          {showShForm && (
            <form onSubmit={handleSaveShareholder} className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-3">
              <div className="font-bold text-indigo-950">{shForm.id ? "Record Shareholding Pattern Change" : "Add Shareholder / Allotment"}</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">Company *</span>
                  <select required value={shForm.entityId} onChange={(e) => setShForm({ ...shForm, entityId: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                    {entities.map((e) => <option key={e.id} value={e.id}>{e.company_code} — {e.name}</option>)}
                  </select>
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">Shareholder Name *</span>
                  <input required value={shForm.holderName} onChange={(e) => setShForm({ ...shForm, holderName: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">Category</span>
                  <select value={shForm.holderType} onChange={(e) => setShForm({ ...shForm, holderType: e.target.value as typeof shForm.holderType })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                    {HOLDER_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">Event Type (History)</span>
                  <select value={shForm.eventType} onChange={(e) => setShForm({ ...shForm, eventType: e.target.value as typeof shForm.eventType })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                    {SHARE_EVENTS.map((ev) => <option key={ev} value={ev}>{ev}</option>)}
                  </select>
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">No. of Shares *</span>
                  <input type="number" step="0.01" min="0" required value={shForm.sharesHeld} onChange={(e) => setShForm({ ...shForm, sharesHeld: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">Face Value (₹)</span>
                  <input type="number" step="0.01" min="0" value={shForm.faceValue} onChange={(e) => setShForm({ ...shForm, faceValue: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">Folio No.</span>
                  <input value={shForm.folioNo} onChange={(e) => setShForm({ ...shForm, folioNo: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">Effective Date</span>
                  <input type="date" value={shForm.effectiveFrom} onChange={(e) => setShForm({ ...shForm, effectiveFrom: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">PAN</span>
                  <input maxLength={10} value={shForm.pan} onChange={(e) => setShForm({ ...shForm, pan: e.target.value.toUpperCase() })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">Share Class</span>
                  <select value={shForm.shareClass} onChange={(e) => setShForm({ ...shForm, shareClass: e.target.value as "EQUITY" | "PREFERENCE" })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                    <option value="EQUITY">EQUITY</option>
                    <option value="PREFERENCE">PREFERENCE</option>
                  </select>
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">SH-4 / PAS-3 Ref</span>
                  <input value={shForm.transferRefNo} onChange={(e) => setShForm({ ...shForm, transferRefNo: e.target.value })} placeholder="SRN / Board Res No." className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
                </label>
                <label className="space-y-1"><span className="text-[10px] font-semibold text-slate-600">Remarks</span>
                  <input value={shForm.notes} onChange={(e) => setShForm({ ...shForm, notes: e.target.value })} placeholder="Transfer / Allotment note" className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700"><input type="checkbox" checked={shForm.isPromoter} onChange={(e) => setShForm({ ...shForm, isPromoter: e.target.checked })} /> Promoter / Promoter Group</label>
                <button type="submit" disabled={busy} className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50">
                  {busy ? "Saving..." : shForm.id ? "Record Pattern Change" : "Save Shareholder"}
                </button>
              </div>
            </form>
          )}

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                <tr>
                  <th className="px-3 py-2">Company</th>
                  <th className="px-3 py-2">Shareholder / Folio</th>
                  <th className="px-3 py-2">Class / Category</th>
                  <th className="px-3 py-2 text-right">Shares</th>
                  <th className="px-3 py-2 text-right">Paid-Up ₹</th>
                  <th className="px-3 py-2 text-right">Holding %</th>
                  <th className="px-3 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shareholders.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-500">No shareholders added yet. Percentages auto-calculate to 100% per entity &amp; share class.</td></tr>}
                {shareholders.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-mono text-[11px] font-semibold">{entityMap.get(s.entity_id)?.company_code || "—"}</td>
                    <td className="px-3 py-2">
                      <div className="font-bold text-slate-900">{s.holder_name} {s.is_promoter && <span className="ml-1 rounded bg-indigo-50 border border-indigo-200 px-1 py-0 text-[9px] font-bold text-indigo-800">PROMOTER</span>}</div>
                      <div className="text-[10.5px] font-mono text-slate-500">Folio: {s.folio_no || "—"} • PAN: {s.pan || "—"}</div>
                    </td>
                    <td className="px-3 py-2 text-[11px]">{s.share_class} • {s.holder_type}</td>
                    <td className="px-3 py-2 text-right font-mono font-semibold">{Number(s.shares_held || 0).toLocaleString("en-IN")}</td>
                    <td className="px-3 py-2 text-right font-mono">₹{Number(s.paid_up_value || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
                    <td className="px-3 py-2 text-right font-mono font-bold text-[#4c3cce]">{Number(s.shareholding_pct || 0).toFixed(2)}%</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      <button type="button" onClick={() => { setShForm({ id: s.id, entityId: s.entity_id, holderName: s.holder_name, holderType: s.holder_type as typeof shForm.holderType, folioNo: s.folio_no || "", pan: s.pan || "", cinLlpin: s.cin_llpin || "", email: s.email || "", mobile: s.mobile || "", shareClass: s.share_class as "EQUITY" | "PREFERENCE", sharesHeld: String(Number(s.shares_held || 0)), faceValue: String(Number(s.face_value || 10)), isPromoter: Boolean(s.is_promoter), effectiveFrom: todayIso, eventType: "TRANSFER_IN", transferRefNo: "", notes: "" }); setShowShForm(true); }} className="rounded border border-slate-200 bg-white p-1 text-slate-700 hover:bg-indigo-50 mr-1" title="Record Transfer / Edit"><Pencil className="h-3.5 w-3.5" /></button>
                      <button type="button" disabled={busy} onClick={() => void handleDeleteShareholder(s)} className="rounded border border-rose-200 bg-white p-1 text-rose-700 hover:bg-rose-50" title="Remove"><Trash2 className="h-3.5 w-3.5" /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ================= TAB 3: SHAREHOLDING PATTERN HISTORY ================= */}
      {subTab === "history" && (
        <div className="space-y-3">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() =>
                triggerCsv(
                  "shareholding-pattern-history.csv",
                  ["Date", "Company", "Shareholder", "Event", "Prev Shares", "New Shares", "Prev %", "New %", "Ref No.", "Actor", "Remarks"],
                  shHistory.map((h) => [
                    h.effective_date, entityMap.get(h.entity_id)?.company_code || "",
                    h.holder_name, h.event_type, h.prev_shares, h.new_shares,
                    h.prev_pct, h.new_pct, h.transfer_ref_no, h.actor_email, h.remarks,
                  ])
                )
              }
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" /> Export Pattern History CSV
            </button>
          </div>
          <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-96">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] sticky top-0">
                <tr>
                  <th className="px-3 py-2">Effective Date</th>
                  <th className="px-3 py-2">Company</th>
                  <th className="px-3 py-2">Event</th>
                  <th className="px-3 py-2">Shareholder</th>
                  <th className="px-3 py-2 text-right">Shares Change</th>
                  <th className="px-3 py-2 text-right">% Shift</th>
                  <th className="px-3 py-2">Ref / Actor</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shHistory.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-500">No shareholding pattern changes logged yet.</td></tr>}
                {shHistory.map((h) => (
                  <tr key={h.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-mono text-[11px]">{h.effective_date || "—"}</td>
                    <td className="px-3 py-2 font-mono text-[11px] font-semibold">{entityMap.get(h.entity_id)?.company_code || "—"}</td>
                    <td className="px-3 py-2"><span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${h.event_type === "REMOVED" || h.event_type === "TRANSFER_OUT" || h.event_type === "BUYBACK" ? "bg-rose-50 border-rose-200 text-rose-800" : "bg-emerald-50 border-emerald-200 text-emerald-800"}`}>{h.event_type}</span></td>
                    <td className="px-3 py-2 font-semibold text-slate-900">{h.holder_name}{h.remarks ? <div className="text-[10px] font-normal text-slate-500">{h.remarks}</div> : null}</td>
                    <td className="px-3 py-2 text-right font-mono text-[11px]">{Number(h.prev_shares).toLocaleString("en-IN")} → <strong>{Number(h.new_shares).toLocaleString("en-IN")}</strong></td>
                    <td className="px-3 py-2 text-right font-mono text-[11px]">{Number(h.prev_pct).toFixed(2)}% → <strong className="text-[#4c3cce]">{Number(h.new_pct).toFixed(2)}%</strong></td>
                    <td className="px-3 py-2 font-mono text-[10.5px] text-slate-600">{h.transfer_ref_no || "—"}<div className="text-slate-400">{h.actor_email || ""}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
