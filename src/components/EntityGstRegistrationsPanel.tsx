"use client";

import { useCallback, useEffect, useState } from "react";
import { Building2, CheckCircle2, Plus, ShieldCheck, Trash2 } from "lucide-react";
import type { Entity, EntityGstRegistration } from "@/db/schema";

const INDIAN_STATES: Array<{ code: string; name: string }> = [
  { code: "01", name: "Jammu & Kashmir" },
  { code: "02", name: "Himachal Pradesh" },
  { code: "03", name: "Punjab" },
  { code: "04", name: "Chandigarh" },
  { code: "05", name: "Uttarakhand" },
  { code: "06", name: "Haryana" },
  { code: "07", name: "Delhi" },
  { code: "08", name: "Rajasthan" },
  { code: "09", name: "Uttar Pradesh" },
  { code: "10", name: "Bihar" },
  { code: "11", name: "Sikkim" },
  { code: "12", name: "Arunachal Pradesh" },
  { code: "13", name: "Nagaland" },
  { code: "14", name: "Manipur" },
  { code: "15", name: "Mizoram" },
  { code: "16", name: "Tripura" },
  { code: "17", name: "Meghalaya" },
  { code: "18", name: "Assam" },
  { code: "19", name: "West Bengal" },
  { code: "20", name: "Jharkhand" },
  { code: "21", name: "Odisha" },
  { code: "22", name: "Chhattisgarh" },
  { code: "23", name: "Madhya Pradesh" },
  { code: "24", name: "Gujarat" },
  { code: "26", name: "Dadra & Nagar Haveli and Daman & Diu" },
  { code: "27", name: "Maharashtra" },
  { code: "29", name: "Karnataka" },
  { code: "30", name: "Goa" },
  { code: "31", name: "Lakshadweep" },
  { code: "32", name: "Kerala" },
  { code: "33", name: "Tamil Nadu" },
  { code: "34", name: "Puducherry" },
  { code: "35", name: "Andaman & Nicobar Islands" },
  { code: "36", name: "Telangana" },
  { code: "37", name: "Andhra Pradesh" },
  { code: "38", name: "Ladakh" },
  { code: "97", name: "Other Territory" },
];

export function EntityGstRegistrationsPanel({
  tenantId,
  entities,
  defaultEntityId,
  onReloadWorkspace,
}: {
  tenantId: string;
  entities: Entity[];
  defaultEntityId?: string;
  onReloadWorkspace?: () => void;
}) {
  const [entityId, setEntityId] = useState<string>(
    defaultEntityId && defaultEntityId !== "ALL" ? defaultEntityId : entities[0]?.id ?? ""
  );
  const [regs, setRegs] = useState<EntityGstRegistration[]>([]);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const selectedEntity = entities.find((e) => e.id === entityId) ?? entities[0] ?? null;

  const [panInput, setPanInput] = useState(selectedEntity?.pan_number || "");
  const [cinInput, setCinInput] = useState(
    (selectedEntity as (Entity & { cin_number?: string }) | null)?.cin_number || ""
  );
  const [showAddForm, setShowAddForm] = useState(false);

  const [label, setLabel] = useState("Delhi Branch Registration");
  const [stateCode, setStateCode] = useState("07");
  const [addressType, setAddressType] = useState("Primary");
  const [regType, setRegType] = useState<"Regular" | "Composition" | "Regular - SEZ">("Regular");
  const [gstin, setGstin] = useState("");
  const [periodicity, setPeriodicity] = useState<"Monthly" | "Quarterly">("Monthly");
  const [gstUsername, setGstUsername] = useState("");
  const [filingMode, setFilingMode] = useState<"EVC" | "DSC">("EVC");
  const [otherTerritory, setOtherTerritory] = useState(false);
  const [einvoice, setEinvoice] = useState(false);
  const [eway, setEway] = useState(true);
  const [ewayFrom, setEwayFrom] = useState(() => {
    const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
    return `${ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1}-04-01`;
  });
  const [ewayIntra, setEwayIntra] = useState(true);
  const [ewayThreshold, setEwayThreshold] = useState("50000");
  const [dispatchFrom, setDispatchFrom] = useState("Primary");
  const [hsnMinLen, setHsnMinLen] = useState<4 | 6>(4);
  const [isPrimary, setIsPrimary] = useState(false);

  const loadRegs = useCallback(async (targetEntityId = entityId) => {
    if (!tenantId || !targetEntityId) return;
    setLoading(true);
    try {
      const res = await fetch(
        `/api/accounting/gst-registrations?tenantId=${encodeURIComponent(tenantId)}&entityId=${encodeURIComponent(targetEntityId)}`,
        { cache: "no-store" }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to load GST registrations");
      setRegs((json.registrations as EntityGstRegistration[]) ?? []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Load error");
    } finally {
      setLoading(false);
    }
  }, [tenantId, entityId]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadRegs(entityId);
    }, 0);
    return () => clearTimeout(t);
  }, [entityId, loadRegs]);

  function handleSelectEntity(nextId: string) {
    setEntityId(nextId);
    setRegs([]);
    setErr(null);
    setNotice(null);
    const nextEnt = entities.find((e) => e.id === nextId) ?? null;
    setPanInput(nextEnt?.pan_number || "");
    setCinInput((nextEnt as (Entity & { cin_number?: string }) | null)?.cin_number || "");
  }

  async function savePanCin() {
    if (!selectedEntity) return;
    setErr(null);
    setNotice(null);
    try {
      const res = await fetch("/api/accounting/gst-registrations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_pan_cin",
          tenantId,
          entityId: selectedEntity.id,
          panNumber: panInput,
          cinNumber: cinInput,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(typeof json.error === "string" ? json.error : "Failed to save PAN/CIN");
        return;
      }
      setNotice(`PAN/CIN saved for ${selectedEntity.name}.`);
      onReloadWorkspace?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Network error while saving PAN/CIN");
    }
  }

  async function handleAddRegistration(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedEntity) return;
    setErr(null);
    setNotice(null);
    const st = INDIAN_STATES.find((s) => s.code === stateCode) ?? { code: stateCode, name: "India" };
    try {
      const res = await fetch("/api/accounting/gst-registrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: selectedEntity.id,
          label,
          stateName: st.name,
          stateCode: st.code,
          addressType,
          registrationType: regType,
          assesseeOtherTerritory: otherTerritory,
          gstin: gstin.trim().toUpperCase(),
          periodicityGstr1: periodicity,
          gstUsername,
          filingMode,
          einvoiceApplicable: einvoice,
          ewayApplicable: eway,
          ewayApplicableFrom: ewayFrom,
          ewayIntrastate: ewayIntra,
          ewayThresholdLimit: Math.max(0, Number.isFinite(Number(ewayThreshold)) && ewayThreshold.trim() !== "" ? Number(ewayThreshold) : 50000),
          ewayDispatchFrom: dispatchFrom,
          hsnMinLength: hsnMinLen,
          isPrimary: isPrimary || regs.length === 0,
          status: "Active",
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(typeof json.error === "string" ? json.error : "Invalid registration details / GSTIN checksum");
        return;
      }
      setNotice(`Added GSTIN ${gstin.trim().toUpperCase()} (${st.name}) to ${selectedEntity.name}.`);
      setGstin("");
      setShowAddForm(false);
      await loadRegs();
      onReloadWorkspace?.();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Network error while adding registration");
    }
  }

  async function setPrimaryReg(regId: string) {
    if (!selectedEntity) return;
    setErr(null);
    try {
      const res = await fetch("/api/accounting/gst-registrations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_registration",
          tenantId,
          entityId: selectedEntity.id,
          id: regId,
          isPrimary: true,
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setErr(typeof j.error === "string" && j.error ? j.error : `Failed to update primary GSTIN (HTTP ${res.status})`);
        return;
      }
      setNotice("Primary GST registration updated.");
      await loadRegs();
      onReloadWorkspace?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Network error");
    }
  }

  async function deleteReg(regId: string) {
    if (!window.confirm("Remove this GST registration record?")) return;
    setErr(null);
    try {
      const res = await fetch(
        `/api/accounting/gst-registrations?tenantId=${encodeURIComponent(tenantId)}&id=${encodeURIComponent(regId)}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setErr(typeof j.error === "string" && j.error ? j.error : `Failed to remove GST registration (HTTP ${res.status})`);
        return;
      }
      setNotice("GST registration removed.");
      await loadRegs();
      onReloadWorkspace?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Network error");
    }
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#4c3cce]" />
            Multi-State GST Registrations &amp; PAN/CIN Master
          </h3>
          <p className="text-[11px] text-slate-500">
            Configure unlimited GSTINs per company (Regular, Composition, SEZ), periodicity, e-Invoice &amp; e-Way Bill thresholds, and statutory PAN/CIN.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={entityId}
            onChange={(e) => handleSelectEntity(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-900"
          >
            {entities.map((ent) => (
              <option key={ent.id} value={ent.id}>
                [{ent.company_code}] {ent.name} ({ent.entity_role})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-3 py-1.5 font-semibold text-white"
          >
            <Plus className="h-3.5 w-3.5" /> Add GSTIN
          </button>
        </div>
      </div>

      {notice && <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-1.5 text-emerald-800">{notice}</div>}
      {err && <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-1.5 text-rose-800">{err}</div>}

      {selectedEntity && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <div>
            <label className="text-[10px] font-bold uppercase text-slate-500">PAN / Income Tax No.</label>
            <input
              value={panInput}
              onChange={(e) => setPanInput(e.target.value.toUpperCase())}
              maxLength={10}
              placeholder="ABCDE1234F"
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase"
            />
          </div>
          <div>
            <label className="text-[10px] font-bold uppercase text-slate-500">Corporate Identity No. (CIN)</label>
            <input
              value={cinInput}
              onChange={(e) => setCinInput(e.target.value.toUpperCase())}
              maxLength={21}
              placeholder="U12345DL2026PTC000001"
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase"
            />
          </div>
          <div className="flex items-end">
            <button
              type="button"
              onClick={() => void savePanCin()}
              className="rounded-lg border border-[#4c3cce] text-[#4c3cce] hover:bg-indigo-50 px-3 py-1.5 font-semibold"
            >
              Save PAN / CIN Details
            </button>
          </div>
        </div>
      )}

      {showAddForm && (
        <form onSubmit={handleAddRegistration} className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3">
          <input required value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Registration Label (e.g. Delhi Warehouse)" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
          <input
            required
            maxLength={15}
            value={gstin}
            onChange={(e) => {
              const v = e.target.value.toUpperCase();
              setGstin(v);
              if (/^\d{2}/.test(v)) setStateCode(v.slice(0, 2));
            }}
            placeholder="15-digit GSTIN"
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase"
          />
          <select value={stateCode} onChange={(e) => setStateCode(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
            {INDIAN_STATES.map((s) => (
              <option key={s.code} value={s.code}>
                {s.code} - {s.name}
              </option>
            ))}
          </select>
          <select value={regType} onChange={(e) => setRegType(e.target.value as "Regular" | "Composition" | "Regular - SEZ")} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
            <option value="Regular">Regular</option>
            <option value="Composition">Composition</option>
            <option value="Regular - SEZ">Regular - SEZ</option>
          </select>
          <select value={periodicity} onChange={(e) => setPeriodicity(e.target.value as "Monthly" | "Quarterly")} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
            <option value="Monthly">GSTR-1: Monthly</option>
            <option value="Quarterly">GSTR-1: Quarterly (QRMP)</option>
          </select>
          <input value={addressType} onChange={(e) => setAddressType(e.target.value)} placeholder="Address Type (Primary/Godown)" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
          <input value={gstUsername} onChange={(e) => setGstUsername(e.target.value)} placeholder="GST Portal Username" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
          <select value={filingMode} onChange={(e) => setFilingMode(e.target.value as "EVC" | "DSC")} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
            <option value="EVC">Filing Mode: EVC</option>
            <option value="DSC">Filing Mode: DSC</option>
          </select>
          <input type="number" min={0} value={ewayThreshold} onChange={(e) => setEwayThreshold(e.target.value)} placeholder="e-Way Threshold ₹" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
          <input type="date" value={ewayFrom} onChange={(e) => setEwayFrom(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
          <input value={dispatchFrom} onChange={(e) => setDispatchFrom(e.target.value)} placeholder="Dispatch From" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
          <select value={hsnMinLen} onChange={(e) => setHsnMinLen(Number(e.target.value) === 6 ? 6 : 4)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
            <option value={4}>Min HSN Digits: 4 (≤5 Cr)</option>
            <option value={6}>Min HSN Digits: 6 (&gt;5 Cr)</option>
          </select>
          <div className="sm:col-span-4 flex flex-wrap items-center gap-4 text-[11px]">
            <label className="inline-flex items-center gap-1"><input type="checkbox" checked={einvoice} onChange={(e) => setEinvoice(e.target.checked)} /> e-Invoicing Applicable</label>
            <label className="inline-flex items-center gap-1"><input type="checkbox" checked={eway} onChange={(e) => setEway(e.target.checked)} /> e-Way Bill Applicable</label>
            <label className="inline-flex items-center gap-1"><input type="checkbox" checked={ewayIntra} onChange={(e) => setEwayIntra(e.target.checked)} /> Intrastate e-Way Bill</label>
            <label className="inline-flex items-center gap-1"><input type="checkbox" checked={otherTerritory} onChange={(e) => setOtherTerritory(e.target.checked)} /> Other Territory</label>
            <label className="inline-flex items-center gap-1"><input type="checkbox" checked={isPrimary} onChange={(e) => setIsPrimary(e.target.checked)} /> Mark Primary</label>
            <button type="submit" className="ml-auto rounded-lg bg-[#4c3cce] px-4 py-1.5 font-bold text-white hover:bg-[#3f31b8]">Save Registration</button>
          </div>
        </form>
      )}

      <div className="overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full text-[11px]">
          <thead className="bg-slate-100 border-b text-slate-600 font-bold">
            <tr>
              <th className="py-2 px-3 text-left">Label / State</th>
              <th className="py-2 px-2 text-left">GSTIN / UIN</th>
              <th className="py-2 px-2 text-left">Type / Periodicity</th>
              <th className="py-2 px-2 text-left">e-Invoice / e-Way Bill</th>
              <th className="py-2 px-2 text-left">HSN Digits</th>
              <th className="py-2 px-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {regs.map((r) => (
              <tr key={r.id} className="hover:bg-slate-50">
                <td className="py-2 px-3">
                  <div className="font-semibold text-slate-900 flex items-center gap-1">
                    <Building2 className="h-3.5 w-3.5 text-slate-400" />
                    {r.label}
                    {r.is_primary && <span className="rounded bg-emerald-100 text-emerald-800 px-1.5 py-0.5 text-[9px] font-bold">Primary</span>}
                  </div>
                  <div className="text-[10px] text-slate-500">{r.state_code} — {r.state_name} ({r.address_type})</div>
                </td>
                <td className="py-2 px-2 font-mono font-bold text-[#4c3cce]">{r.gstin}</td>
                <td className="py-2 px-2">
                  {r.registration_type} • <span className="font-semibold">{r.periodicity_gstr1}</span>
                  <div className="text-[10px] text-slate-500">Mode: {r.filing_mode} • Status: {r.status}</div>
                </td>
                <td className="py-2 px-2">
                  <div>e-Inv: {r.einvoice_applicable ? "Yes" : "No"} • e-Way: {r.eway_applicable ? `Yes (₹${Number(r.eway_threshold_limit).toLocaleString("en-IN")})` : "No"}</div>
                  <div className="text-[10px] text-slate-500">Intra: {r.eway_intrastate ? "Yes" : "No"} • From: {r.eway_applicable_from}</div>
                </td>
                <td className="py-2 px-2 font-mono">{r.hsn_min_length} digits</td>
                <td className="py-2 px-3 text-right whitespace-nowrap space-x-1.5">
                  {!r.is_primary && (
                    <button type="button" onClick={() => void setPrimaryReg(r.id)} className="rounded border border-emerald-300 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-50">
                      <CheckCircle2 className="h-3 w-3 inline mr-0.5" /> Set Primary
                    </button>
                  )}
                  <button type="button" onClick={() => void deleteReg(r.id)} className="rounded border border-rose-200 px-1.5 py-0.5 text-rose-600 hover:bg-rose-50">
                    <Trash2 className="h-3 w-3 inline" />
                  </button>
                </td>
              </tr>
            ))}
            {regs.length === 0 && (
              <tr>
                <td colSpan={6} className="py-6 text-center text-slate-400">
                  {loading
                    ? "Loading GST registrations..."
                    : selectedEntity?.gstin
                      ? `Legacy primary GSTIN on company: ${selectedEntity.gstin}. Click "Add GSTIN" to register state-wise branches & e-Way thresholds.`
                      : "No multi-state GST registrations added yet for this company."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
