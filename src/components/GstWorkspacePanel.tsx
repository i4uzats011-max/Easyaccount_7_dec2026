"use client";

import { KeyRound, Lock } from "lucide-react";
import { useMemo, useState } from "react";
import {
  BookOpen,
  Calculator,
  Calendar,
  CheckCircle2,
  Download,
  ExternalLink,
  FileCheck2,
  FileSpreadsheet,
  Landmark,
  RefreshCw,
  ShieldCheck,
  Truck,
  Upload,
} from "lucide-react";
import type { Entity, GlAccount, PartyProfile, Voucher } from "@/db/schema";
import type { GstTaxpayerProfileType } from "@/lib/features";
import { isValidIndianPincode, normalizePincode } from "@/lib/pincode-utils";
import type { GstComplianceData } from "./SapEnterprisePanels";
import { GstSmartInput } from "./GstSmartInput";

export type GstSection =
  | "computation"
  | "returns"
  | "reconciliation"
  | "ledgers"
  | "eway"
  | "einvoice"
  | "verify_rules";
type ReturnSubTab = "return_file" | "gstr1" | "gstr2" | "gstr3b" | "other_returns";
type ReconSubTab = "return_recon" | "ledger_recon";
type LedgerSubTab = "CREDIT_LEDGER" | "CASH_LEDGER" | "LIABILITY_LEDGER";
type PeriodMode = "MONTH" | "QUARTER" | "FY" | "CUSTOM";

interface GstWorkspacePanelProps {
  tenantId: string;
  entities: Entity[];
  selectedEntityId: string;
  onSelectEntityId: (id: string) => void;
  vouchers: Voucher[];
  parties: PartyProfile[];
  accounts?: GlAccount[];
  compliance?: GstComplianceData;
  lastS3Url: string | null;
  activeSection?: GstSection;
  onChangeSection?: (sec: GstSection) => void;
  onArchiveAuditPack: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}

function fmt(n: number) {
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function downloadJsonFile(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function GstWorkspacePanel({
  tenantId,
  entities,
  selectedEntityId,
  onSelectEntityId,
  vouchers,
  parties,
  accounts = [],
  compliance,
  lastS3Url,
  activeSection,
  onChangeSection,
  onArchiveAuditPack,
  onRefresh,
  onStatus,
  onError,
}: GstWorkspacePanelProps) {
  const currentEntity = useMemo(
    () => entities.find((e) => e.id === selectedEntityId) ?? entities[0] ?? null,
    [entities, selectedEntityId]
  );

  // Clean 2-level GST Compliances navigation (synced with left sidebar!)
  const [internalSection, setInternalSection] = useState<GstSection>("returns");
  const section = activeSection ?? internalSection;
  const setSection = (next: GstSection) => {
    setInternalSection(next);
    onChangeSection?.(next);
  };

  const [returnTab, setReturnTab] = useState<ReturnSubTab>("return_file");
  const [reconTab, setReconTab] = useState<ReconSubTab>("return_recon");
  const [ledgerTab, setLedgerTab] = useState<LedgerSubTab>("CREDIT_LEDGER");
  const [apiFetchSummary, setApiFetchSummary] = useState<Record<string, unknown> | null>(null);

  // Comprehensive Period / Custom Date Range Selector (applies across ALL GST views)
  const [periodMode, setPeriodMode] = useState<PeriodMode>("MONTH");
  const [selectedMonth, setSelectedMonth] = useState("2026-12"); // YYYY-MM
  const [selectedQuarter, setSelectedQuarter] = useState<"Q1" | "Q2" | "Q3" | "Q4">("Q3");
  const [fromDate, setFromDate] = useState("2026-12-01");
  const [toDate, setToDate] = useState("2026-12-31");

  const resolvedRange = useMemo(() => {
    if (periodMode === "CUSTOM") {
      const f = fromDate || "2026-04-01";
      const t = toDate || f;
      const [y, m] = t.split("-");
      return { from: f, to: t, retPeriod: `${(m || "12").padStart(2, "0")}${y || "2026"}` };
    }
    if (periodMode === "FY") {
      return { from: "2026-04-01", to: "2027-03-31", retPeriod: "032027" };
    }
    if (periodMode === "QUARTER") {
      const qMap: Record<"Q1" | "Q2" | "Q3" | "Q4", { from: string; to: string; retPeriod: string }> = {
        Q1: { from: "2026-04-01", to: "2026-06-30", retPeriod: "062026" },
        Q2: { from: "2026-07-01", to: "2026-09-30", retPeriod: "092026" },
        Q3: { from: "2026-10-01", to: "2026-12-31", retPeriod: "122026" },
        Q4: { from: "2027-01-01", to: "2027-03-31", retPeriod: "032027" },
      };
      return qMap[selectedQuarter];
    }
    // MONTH
    const [yrStr, moStr] = (selectedMonth || "2026-12").split("-");
    const yr = Number(yrStr) || 2026;
    const mo = Number(moStr) || 12;
    const lastDay = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
    return {
      from: `${yrStr}-${String(mo).padStart(2, "0")}-01`,
      to: `${yrStr}-${String(mo).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
      retPeriod: `${String(mo).padStart(2, "0")}${yrStr}`,
    };
  }, [periodMode, selectedMonth, selectedQuarter, fromDate, toDate]);

  const retPeriod = resolvedRange.retPeriod;
  const [iffMode, setIffMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showRawDebug, setShowRawDebug] = useState(false);
  const [apiFeedback, setApiFeedback] = useState<Record<string, unknown> | null>(null);

  // Interactive Portal API Credentials Modal (auto-prompts on Click if not configured!)
  const [showCredModal, setShowCredModal] = useState(false);
  const [pendingAction, setPendingAction] = useState<{ action: string; extra?: Record<string, unknown>; label: string } | null>(null);
  const [credUsername, setCredUsername] = useState(currentEntity?.eway_username ?? "");
  const [credPassword, setCredPassword] = useState("");
  const [credApiKey, setCredApiKey] = useState("");
  const hasPortalCreds = Boolean(currentEntity?.eway_username?.trim());

  // Portal Import / Reconciliation JSON State
  const [portalGstr1Json, setPortalGstr1Json] = useState("");
  const [gstr1ReconResult, setGstr1ReconResult] = useState<Record<string, unknown> | null>(null);
  const [portalGstr2Json, setPortalGstr2Json] = useState("");
  const [autoPostMissing, setAutoPostMissing] = useState(false);
  const [gstr2ReconResult, setGstr2ReconResult] = useState<Record<string, unknown> | null>(null);
  const [ledgerJsonText, setLedgerJsonText] = useState("");
  const [ledgerImportResult, setLedgerImportResult] = useState<Record<string, unknown> | null>(null);

  // Profile-Based Annual & Special Return Switcher
  const [taxpayerProfile, setTaxpayerProfile] = useState<GstTaxpayerProfileType>("REGULAR");
  const [compRatePct, setCompRatePct] = useState(1);

  // E-Way Bill / E-Invoice / Verification
  const [supplyType, setSupplyType] = useState<"O" | "I">("O");
  const [transactionType, setTransactionType] = useState<"1" | "2" | "3" | "4">("1");
  const [fromPincode, setFromPincode] = useState(normalizePincode(currentEntity?.pincode) || "110001");
  const [toPincode, setToPincode] = useState("400001");
  const [distanceKm, setDistanceKm] = useState("0");
  const [vehicleNo, setVehicleNo] = useState("DL01GC1234");
  const [hsnCode, setHsnCode] = useState("8471");
  const [itemName, setItemName] = useState("Goods / Equipment");
  const [gstinVerifyInput, setGstinVerifyInput] = useState("");
  const [gstinVerifyResult, setGstinVerifyResult] = useState<Record<string, unknown> | null>(null);

  const entityVouchers = useMemo(() => {
    const byEntity = currentEntity ? vouchers.filter((v) => v.entity_id === currentEntity.id) : vouchers;
    return byEntity.filter((v) => {
      const d = (v.supplier_invoice_date || v.posting_date || "").slice(0, 10);
      return (!resolvedRange.from || d >= resolvedRange.from) && (!resolvedRange.to || d <= resolvedRange.to);
    });
  }, [vouchers, currentEntity, resolvedRange.from, resolvedRange.to]);

  const salesVouchers = useMemo(
    () => entityVouchers.filter((v) => v.voucher_type === "SALES"),
    [entityVouchers]
  );
  const purchaseVouchers = useMemo(
    () => entityVouchers.filter((v) => v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE"),
    [entityVouchers]
  );

  const compStats = useMemo(() => {
    const outTaxable = salesVouchers.reduce((s, v) => s + Number(v.taxable_amount || 0), 0);
    const outGst = salesVouchers.reduce((s, v) => s + Number(v.gst_amount || 0), 0);
    const inTaxable = purchaseVouchers.reduce((s, v) => s + Number(v.taxable_amount || 0), 0);
    const inGst = purchaseVouchers.reduce((s, v) => s + Number(v.gst_amount || 0), 0);

    const ownState = (currentEntity?.gstin || currentEntity?.state_code || "07").slice(0, 2);
    let outIgst = 0;
    let outCgst = 0;
    let outSgst = 0;
    for (const v of salesVouchers) {
      const g = Number(v.gst_amount || 0);
      const pg = (v.party_gstin || "").trim();
      if (pg.length >= 2 && pg.slice(0, 2) !== ownState) {
        outIgst += g;
      } else {
        outCgst += g / 2;
        outSgst += g / 2;
      }
    }

    let inIgst = 0;
    let inCgst = 0;
    let inSgst = 0;
    for (const v of purchaseVouchers) {
      const g = Number(v.gst_amount || 0);
      const pg = (v.party_gstin || "").trim();
      if (pg.length >= 2 && pg.slice(0, 2) !== ownState) {
        inIgst += g;
      } else {
        inCgst += g / 2;
        inSgst += g / 2;
      }
    }

    const netIgst = outIgst - inIgst;
    const netCgst = outCgst - inCgst;
    const netSgst = outSgst - inSgst;
    const netPayable = outGst - inGst;
    const b2bCount = salesVouchers.filter((v) => (v.party_gstin || "").trim().length === 15).length;

    // Sec 49(5) / Rule 88A Mandated Order: IGST credit exhausted first (IGST -> CGST -> SGST) before CGST/SGST credit
    const igstUsedForIgst = Math.min(outIgst, inIgst);
    const remIgstCreditAfterIgst = Math.max(0, inIgst - igstUsedForIgst);
    const igstUsedForCgst = Math.min(outCgst, remIgstCreditAfterIgst);
    const igstUsedForSgst = Math.min(outSgst, Math.max(0, remIgstCreditAfterIgst - igstUsedForCgst));

    const cashIgst = Math.max(0, outIgst - igstUsedForIgst);
    const cashCgst = Math.max(0, outCgst - igstUsedForCgst - inCgst);
    const cashSgst = Math.max(0, outSgst - igstUsedForSgst - inSgst);

    const hsnMap = new Map<string, { hsn: string; count: number; taxable: number; igst: number; cgst: number; sgst: number }>();
    for (const v of salesVouchers) {
      const hsnMatch = (v.narration || "").match(/hsn[:\s-]*(\d{4,8})/i);
      const hsn = hsnMatch ? hsnMatch[1] : "8471";
      const row = hsnMap.get(hsn) ?? { hsn, count: 0, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
      const pg = (v.party_gstin || "").trim();
      const g = Number(v.gst_amount || 0);
      row.count += 1;
      row.taxable += Number(v.taxable_amount || 0);
      if (pg.length >= 2 && pg.slice(0, 2) !== ownState) row.igst += g;
      else {
        row.cgst += g / 2;
        row.sgst += g / 2;
      }
      hsnMap.set(hsn, row);
    }

    return {
      outTaxable,
      outGst,
      outIgst,
      outCgst,
      outSgst,
      inTaxable,
      inGst,
      inIgst,
      inCgst,
      inSgst,
      netIgst,
      netCgst,
      netSgst,
      netPayable,
      cashIgst,
      cashCgst,
      cashSgst,
      b2bCount,
      b2cCount: salesVouchers.length - b2bCount,
      hsnSummary: Array.from(hsnMap.values()),
    };
  }, [salesVouchers, purchaseVouchers, currentEntity]);

  const parsedPortalGstr1Map = useMemo(() => {
    const map = new Map<string, { taxable: number; gstin: string }>();
    if (!portalGstr1Json.trim()) return map;
    try {
      const parsed = JSON.parse(portalGstr1Json) as Record<string, unknown>;
      const b2b = Array.isArray(parsed.b2b) ? (parsed.b2b as Array<Record<string, unknown>>) : [];
      for (const grp of b2b) {
        const ctin = String(grp.ctin || "");
        const invs = Array.isArray(grp.inv) ? (grp.inv as Array<Record<string, unknown>>) : [];
        for (const inv of invs) {
          const inum = String(inv.inum || "").trim().toUpperCase();
          const val = Number(inv.val || 0);
          if (inum) map.set(inum, { taxable: val, gstin: ctin });
        }
      }
    } catch {
      // ignore partial text
    }
    return map;
  }, [portalGstr1Json]);

  const entityGstLedgers = useMemo(() => {
    if (!currentEntity) return [];
    return accounts.filter(
      (a) =>
        a.entity_id === currentEntity.id &&
        (a.name.toLowerCase().includes("gst") ||
          a.name.toLowerCase().includes("credit ledger") ||
          a.name.toLowerCase().includes("cash ledger") ||
          a.name.toLowerCase().includes("liability"))
    );
  }, [accounts, currentEntity]);

  async function executeGspActionNow(action: string, extra?: Record<string, unknown>) {
    if (!currentEntity) return;
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/gst/gsp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          tenantId,
          entityId: currentEntity.id,
          retPeriod,
          fromDate: resolvedRange.from,
          toDate: resolvedRange.to,
          gstin: currentEntity.gstin || "",
          supplyType,
          transactionType,
          fromPincode: normalizePincode(fromPincode),
          toPincode: normalizePincode(toPincode),
          transDistance: Number(distanceKm) || 0,
          vehicleNo,
          itemName,
          hsnCode,
          iffMode,
          ...extra,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `GSP ${action} failed`);
      if (json.resolvedDistanceKm && Number(json.resolvedDistanceKm) > 0) {
        setDistanceKm(String(json.resolvedDistanceKm));
      }
      setApiFeedback(json);
      setApiFetchSummary(json);
      if (action === "gstr1_fetch" && json.gspResponse) {
        const resp = json.gspResponse as Record<string, unknown>;
        const payloadToLoad = resp.b2b ? resp : (resp.data as Record<string, unknown>) ?? cleanBooksGstr1Json;
        setPortalGstr1Json(JSON.stringify(payloadToLoad, null, 2));
      }
      if ((action === "gstr2a_fetch" || action === "gstr2b_fetch") && json.gspResponse) {
        setPortalGstr2Json(JSON.stringify(json.gspResponse, null, 2));
      }
      if (action === "gst_ledgers_fetch" && json.gspResponse) {
        setLedgerJsonText(JSON.stringify(json.gspResponse, null, 2));
      }
      onStatus(`Completed ${action} (${resolvedRange.from} to ${resolvedRange.to}) ✓`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "GST operation failed");
    } finally {
      setBusy(false);
    }
  }

  async function runGspAction(action: string, extra?: Record<string, unknown>) {
    // Prompt user for GSTN/NIC API credentials cleanly on click if not configured yet
    if (!hasPortalCreds && extra?.testMode !== true && action !== "ewaybill_agent_scan") {
      const labelMap: Record<string, string> = {
        gstr1_fetch: "Fetch GSTR-1 from GST Portal",
        gstr1_save: "Save GSTR-1 to GST Portal",
        gstr1_file: "File GSTR-1 Return",
        gstr2a_fetch: "Fetch GSTR-2A from GST Portal",
        gstr2b_fetch: "Fetch GSTR-2B from GST Portal",
        gstr3b_fetch: "Fetch GSTR-3B from GST Portal",
        gstr3b_save: "Save GSTR-3B to GST Portal",
        gstr3b_file: "File GSTR-3B Return",
        gst_ledgers_fetch: "Fetch GST Credit/Cash/Liability Ledgers",
        ewaybill_generate: "Generate E-Way Bill (NIC Portal)",
        einvoice_generate: "Generate E-Invoice IRN & Signed QR (NIC IRP)",
      };
      setCredUsername(currentEntity?.eway_username ?? "");
      setPendingAction({ action, extra, label: labelMap[action] ?? action });
      setShowCredModal(true);
      return;
    }
    await executeGspActionNow(action, extra);
  }

  async function handleSaveCredentialsAndRun(e: React.FormEvent) {
    e.preventDefault();
    if (!currentEntity || !credUsername.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/entities", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: currentEntity.id,
          ewayUsername: credUsername.trim(),
          ...(credPassword.trim() ? { ewayPassword: credPassword.trim() } : {}),
          ...(credApiKey.trim() ? { ewayApiKey: credApiKey.trim() } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to save GST/NIC credentials");
      setShowCredModal(false);
      setCredPassword("");
      setCredApiKey("");
      await onRefresh();
      onStatus(`Saved API Credentials for ${currentEntity.company_code} ✓`);
      if (pendingAction) {
        const nextAct = pendingAction;
        setPendingAction(null);
        await executeGspActionNow(nextAct.action, nextAct.extra);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save credentials");
    } finally {
      setBusy(false);
    }
  }

  async function runImportReconcile(
    kind: string,
    jsonText: string,
    postMissing: boolean,
    setOut: (d: Record<string, unknown>) => void
  ) {
    if (!currentEntity || !jsonText.trim()) return;
    setBusy(true);
    onError(null);
    try {
      let parsedPayload: unknown;
      try {
        parsedPayload = JSON.parse(jsonText);
      } catch {
        throw new Error("Invalid JSON — upload or paste valid GST Portal .json file.");
      }
      const res = await fetch("/api/gst/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: currentEntity.id,
          importType: kind,
          returnPeriod: retPeriod,
          postMissingToBooks: postMissing,
          payload: parsedPayload,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "GST Import / Reconciliation failed");
      setOut(json);
      onStatus(`Processed ${kind} successfully ✓`);
      if (postMissing) await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Reconciliation error");
    } finally {
      setBusy(false);
    }
  }

  async function handleLookupGstin(mode: "local" | "api") {
    const clean = gstinVerifyInput.trim().toUpperCase();
    if (!clean) return;
    setBusy(true);
    onError(null);
    try {
      const res = await fetch(`/api/gst/lookup?gstin=${encodeURIComponent(clean)}&mode=${mode}`);
      const json = await res.json();
      setGstinVerifyResult(json);
      onStatus(json.ok ? `Verified GSTIN: ${json.tradeName || json.legalName || clean}` : `GSTIN check: ${json.error || "See details"}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "GSTIN lookup failed");
    } finally {
      setBusy(false);
    }
  }

  const cleanBooksGstr1Json = useMemo(() => {
    const b2bMap = new Map<string, Array<{ inum: string; idt: string; val: number; txval: number; gst: number }>>();
    for (const v of salesVouchers) {
      const g = (v.party_gstin || "").trim().toUpperCase();
      if (g.length === 15) {
        const list = b2bMap.get(g) ?? [];
        list.push({
          inum: v.voucher_number,
          idt: v.posting_date.split("-").reverse().join("-"),
          val: Number(v.total_amount || 0),
          txval: Number(v.taxable_amount || 0),
          gst: Number(v.gst_amount || 0),
        });
        b2bMap.set(g, list);
      }
    }
    return {
      gstin: currentEntity?.gstin || "",
      fp: retPeriod,
      periodRange: { from: resolvedRange.from, to: resolvedRange.to },
      mode: iffMode ? "IFF_QUARTERLY" : "REGULAR_MONTHLY",
      b2b: Array.from(b2bMap.entries()).map(([ctin, inv]) => ({ ctin, inv })),
      hsn: { data: compStats.hsnSummary },
      doc_issue: {
        doc_det: [
          {
            doc_num: 1,
            docs: [
              {
                num: 1,
                from: salesVouchers[salesVouchers.length - 1]?.voucher_number || "INV-001",
                to: salesVouchers[0]?.voucher_number || "INV-001",
                totnum: salesVouchers.length,
                cancel: 0,
                net_issue: salesVouchers.length,
              },
            ],
          },
        ],
      },
      summary: { outTaxable: compStats.outTaxable, outGst: compStats.outGst },
    };
  }, [salesVouchers, currentEntity, retPeriod, resolvedRange.from, resolvedRange.to, iffMode, compStats]);

  const topSections: Array<{ id: GstSection; label: string; icon: typeof Calculator }> = [
    { id: "computation", label: "GST Computation", icon: Calculator },
    { id: "returns", label: "Return Filing", icon: FileSpreadsheet },
    { id: "reconciliation", label: "Reconciliation (Return / Ledger)", icon: FileCheck2 },
    { id: "ledgers", label: "GST Ledgers (Credit / Cash / Liability)", icon: Landmark },
    { id: "eway", label: "E-Way Bill", icon: Truck },
    { id: "einvoice", label: "E-Invoicing (IRN)", icon: ShieldCheck },
    { id: "verify_rules", label: "GSTIN Check & Portals", icon: BookOpen },
  ];

  return (
    <div className="space-y-4">
      {/* Main Header: GST Compliances + API Credentials Pill + Universal Period Filter */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[#4c3cce]" />
              GST Compliances — {topSections.find((s) => s.id === section)?.label} ({currentEntity?.company_code || "HQ"})
            </h2>
            <p className="text-xs text-slate-500">
              Active Filter: <span className="font-mono font-semibold text-slate-700">{resolvedRange.from}</span> to{" "}
              <span className="font-mono font-semibold text-slate-700">{resolvedRange.to}</span> (Period{" "}
              <span className="font-mono font-bold text-[#4c3cce]">{retPeriod}</span>) • {salesVouchers.length} Sales / {purchaseVouchers.length} Purchases
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={currentEntity?.id || ""}
              onChange={(e) => onSelectEntityId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-semibold text-slate-800"
            >
              {entities.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.company_code} — {e.name} ({e.gstin || "No GSTIN"})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                setPendingAction(null);
                setCredUsername(currentEntity?.eway_username ?? "");
                setShowCredModal(true);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-semibold ${
                hasPortalCreds
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-amber-300 bg-amber-50 text-amber-900"
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              {hasPortalCreds ? `API Credentials Saved (${currentEntity?.eway_username})` : "Setup API Credentials"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onArchiveAuditPack}
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce] hover:bg-indigo-100"
            >
              <Download className="h-3.5 w-3.5" /> Archive S3 Pack
            </button>
          </div>
        </div>

        {/* Period & Custom From-To Date Filter Bar — active for Computation, Filing, Recon, Ledgers, E-Way Bill & E-Invoice */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 text-xs">
          <span className="inline-flex items-center gap-1 font-bold text-slate-600">
            <Calendar className="h-3.5 w-3.5 text-[#4c3cce]" /> Select Period:
          </span>
          {(
            [
              ["MONTH", "Monthly"],
              ["QUARTER", "Quarterly"],
              ["FY", "Full FY 2026-27"],
              ["CUSTOM", "Custom Dates (From – To)"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setPeriodMode(id)}
              className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                periodMode === id ? "bg-[#4c3cce] text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
          {periodMode === "MONTH" && (
            <input
              type="month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 font-mono font-semibold text-slate-800"
            />
          )}
          {periodMode === "QUARTER" && (
            <select
              value={selectedQuarter}
              onChange={(e) => setSelectedQuarter(e.target.value as "Q1" | "Q2" | "Q3" | "Q4")}
              className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 font-semibold text-slate-800"
            >
              <option value="Q1">Q1 (Apr – Jun 2026)</option>
              <option value="Q2">Q2 (Jul – Sep 2026)</option>
              <option value="Q3">Q3 (Oct – Dec 2026)</option>
              <option value="Q4">Q4 (Jan – Mar 2027)</option>
            </select>
          )}
          {periodMode === "CUSTOM" && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-slate-500 font-medium">From</span>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 font-mono text-slate-800"
              />
              <span className="text-slate-500 font-medium">To</span>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 font-mono text-slate-800"
              />
            </div>
          )}
        </div>
      </div>

      {/* Quick Sub-Section Strip (synced with Left Sidebar GST Compliances sub-menu) */}
      <div className="bg-white border border-slate-200 rounded-xl p-2 shadow-sm flex flex-wrap gap-1.5 lg:hidden">
        {topSections.map((sec) => {
          const Icon = sec.icon;
          const active = section === sec.id;
          return (
            <button
              key={sec.id}
              type="button"
              onClick={() => setSection(sec.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                active
                  ? "bg-[#4c3cce] text-white shadow-sm"
                  : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {sec.label}
            </button>
          );
        })}
      </div>

      {/* API Credentials Requirement Modal */}
      {showCredModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" onClick={() => setShowCredModal(false)}>
          <form
            onSubmit={handleSaveCredentialsAndRun}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl space-y-4 text-xs"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Lock className="h-4 w-4 text-[#4c3cce]" />
                  {pendingAction ? pendingAction.label : "GST / E-Way / E-Invoice API Credentials"}
                </h3>
                <p className="text-slate-500 mt-0.5">
                  Live GSTN Portal download/filing, E-Way Bill &amp; E-Invoice IRN requires your GSTN/NIC API credentials saved once per company.
                </p>
              </div>
              <button type="button" onClick={() => setShowCredModal(false)} className="text-slate-400 font-bold text-sm">✕</button>
            </div>
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 space-y-1 text-[11px] text-slate-700">
              <div className="font-bold text-[#4c3cce]">Required Credentials Checklist:</div>
              <div>1. Company GSTIN: <span className="font-mono font-bold">{currentEntity?.gstin || "Not Set in Company Master"}</span></div>
              <div>2. GSTN / NIC / GSP API Username (from ewaybillgst.gov.in / GSP portal)</div>
              <div>3. API Password &amp; GSP Client API Key (encrypted in database)</div>
            </div>
            <div className="space-y-2.5">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">GSTN / NIC / GSP Username *</label>
                <input
                  required
                  value={credUsername}
                  onChange={(e) => setCredUsername(e.target.value)}
                  placeholder="e.g. NIC_API_USER_07"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">API Password *</label>
                <input
                  type="password"
                  value={credPassword}
                  onChange={(e) => setCredPassword(e.target.value)}
                  placeholder="Portal API password (stored encrypted)"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">GSP API Key / Secret (Optional for NIC Sandbox)</label>
                <input
                  type="password"
                  value={credApiKey}
                  onChange={(e) => setCredApiKey(e.target.value)}
                  placeholder="Bearer / GSP Secret Key"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-slate-900"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              {pendingAction && (
                <button
                  type="button"
                  onClick={() => {
                    const nextAct = pendingAction;
                    setShowCredModal(false);
                    setPendingAction(null);
                    void executeGspActionNow(nextAct.action, { ...nextAct.extra, testMode: true });
                  }}
                  className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Run in Sandbox Mode
                </button>
              )}
              <div className="flex gap-2 ml-auto">
                <button type="button" onClick={() => setShowCredModal(false)} className="rounded-lg border border-slate-300 px-3 py-2 font-semibold text-slate-600">
                  Cancel
                </button>
                <button type="submit" disabled={busy || !credUsername.trim()} className="rounded-lg bg-[#4c3cce] px-4 py-2 font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50">
                  Save &amp; {pendingAction ? "Proceed Now" : "Close"}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* ==================== 1. GST COMPUTATION ==================== */}
      {section === "computation" && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                GST Tax Computation Summary ({retPeriod})
              </h3>
              <p className="text-xs text-slate-500">
                Auto-computed from Books: Output Tax (Sales) minus Eligible Input Tax Credit (Purchases &amp; Import BOE IGST)
              </p>
            </div>
            <div className="flex gap-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  setSection("returns");
                  setReturnTab("gstr1");
                }}
                className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]"
              >
                Open GSTR-1 →
              </button>
              <button
                type="button"
                onClick={() => {
                  setSection("reconciliation");
                  setReconTab("return_recon");
                }}
                className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white"
              >
                Open Reconciliation →
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-4">
              <div className="text-[10px] font-bold text-rose-700 uppercase">Total Output GST (Liability)</div>
              <div className="text-xl font-extrabold font-mono text-slate-900 mt-1">₹{fmt(compStats.outGst)}</div>
              <div className="text-[11px] text-slate-600 mt-1">On Sales Turnover ₹{fmt(compStats.outTaxable)}</div>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
              <div className="text-[10px] font-bold text-emerald-700 uppercase">Total Input GST (ITC Credit)</div>
              <div className="text-xl font-extrabold font-mono text-emerald-800 mt-1">₹{fmt(compStats.inGst)}</div>
              <div className="text-[11px] text-slate-600 mt-1">On Purchases &amp; Imports ₹{fmt(compStats.inTaxable)}</div>
            </div>
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-4">
              <div className="text-[10px] font-bold text-[#4c3cce] uppercase">
                {compStats.netPayable >= 0 ? "Net GST Payable (Cash Challan)" : "Closing Input Credit Balance"}
              </div>
              <div className="text-xl font-extrabold font-mono text-[#4c3cce] mt-1">
                ₹{fmt(Math.abs(compStats.netPayable))}
              </div>
              <div className="text-[11px] text-slate-600 mt-1">
                {compStats.netPayable >= 0 ? "Deposit via PMT-06 before 20th" : "Available in Electronic Credit Ledger"}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-2.5">Tax Head</th>
                  <th className="px-4 py-2.5 text-right">Output Liability (Sales) ₹</th>
                  <th className="px-4 py-2.5 text-right">Input Credit (Purchases / BOE) ₹</th>
                  <th className="px-4 py-2.5 text-right">Head Difference ₹</th>
                  <th className="px-4 py-2.5 text-right">Net Cash After Rule 88A (IGST First) ₹</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                <tr>
                  <td className="px-4 py-2.5 font-sans font-semibold text-slate-900">IGST (Inter-State &amp; Imports)</td>
                  <td className="px-4 py-2.5 text-right">₹{fmt(compStats.outIgst)}</td>
                  <td className="px-4 py-2.5 text-right text-emerald-700">₹{fmt(compStats.inIgst)}</td>
                  <td className="px-4 py-2.5 text-right font-bold">₹{fmt(compStats.netIgst)}</td>
                  <td className="px-4 py-2.5 text-right font-bold text-[#4c3cce]">₹{fmt(compStats.cashIgst)}</td>
                </tr>
                <tr>
                  <td className="px-4 py-2.5 font-sans font-semibold text-slate-900">CGST (Intra-State Central)</td>
                  <td className="px-4 py-2.5 text-right">₹{fmt(compStats.outCgst)}</td>
                  <td className="px-4 py-2.5 text-right text-emerald-700">₹{fmt(compStats.inCgst)}</td>
                  <td className="px-4 py-2.5 text-right font-bold">₹{fmt(compStats.netCgst)}</td>
                  <td className="px-4 py-2.5 text-right font-bold text-[#4c3cce]">₹{fmt(compStats.cashCgst)}</td>
                </tr>
                <tr>
                  <td className="px-4 py-2.5 font-sans font-semibold text-slate-900">SGST / UTGST (Intra-State State)</td>
                  <td className="px-4 py-2.5 text-right">₹{fmt(compStats.outSgst)}</td>
                  <td className="px-4 py-2.5 text-right text-emerald-700">₹{fmt(compStats.inSgst)}</td>
                  <td className="px-4 py-2.5 text-right font-bold">₹{fmt(compStats.netSgst)}</td>
                  <td className="px-4 py-2.5 text-right font-bold text-[#4c3cce]">₹{fmt(compStats.cashSgst)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== 2. RETURN FILING (RETURN FILE | 1 | 2 | 3B | PROFILE) ==================== */}
      {section === "returns" && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2 bg-slate-100 p-1.5 rounded-xl border border-slate-200 w-fit text-xs">
            {(
              [
                ["return_file", "Return File (API E-Filing)"],
                ["gstr1", "GSTR-1 (Sales)"],
                ["gstr2", "GSTR-2 (2A / 2B Inward)"],
                ["gstr3b", "GSTR-3B (Monthly Tax)"],
                ["other_returns", "GSTR-4 / 5 / 6 / 7 / 8 / 9 / 9C"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setReturnTab(id)}
                className={`rounded-lg px-3.5 py-1.5 font-semibold transition ${
                  returnTab === id ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {returnTab === "return_file" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Direct GST Return File Console ({retPeriod})
                  </h3>
                  <p className="text-slate-500">
                    1-Click Save, Fetch &amp; File GSTR-1 / IFF and GSTR-3B directly via GSP API or EVC/DSC JSON.
                  </p>
                </div>
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-semibold cursor-pointer">
                  <input type="checkbox" checked={iffMode} onChange={(e) => setIffMode(e.target.checked)} />
                  QRMP / IFF Mode
                </label>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                  <div className="flex justify-between items-center">
                    <span className="font-bold text-slate-900 text-sm">GSTR-1 Outward Return</span>
                    <span className="rounded bg-indigo-100 px-2 py-0.5 text-[10px] font-bold text-[#4c3cce]">Due 11th / 13th</span>
                  </div>
                  <div className="text-slate-600">
                    {salesVouchers.length} Sales Bills • Taxable ₹{fmt(compStats.outTaxable)} • Tax ₹{fmt(compStats.outGst)}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={busy} onClick={() => runGspAction("gstr1_fetch")} className="rounded-lg border border-indigo-200 bg-white px-3 py-1.5 font-semibold text-[#4c3cce]">
                      Fetch GSTR-1 via API
                    </button>
                    <button type="button" disabled={busy} onClick={() => runGspAction("gstr1_save", { payload: cleanBooksGstr1Json })} className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 font-semibold text-emerald-800">
                      Save GSTR-1 to Portal
                    </button>
                    <button type="button" disabled={busy} onClick={() => runGspAction("gstr1_file", { filingMode: "EVC", payload: cleanBooksGstr1Json })} className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white">
                      File GSTR-1 (EVC)
                    </button>
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                  <div className="flex justify-between items-center">
                    <span className="font-bold text-slate-900 text-sm">GSTR-3B Monthly Summary Return</span>
                    <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">Due 20th</span>
                  </div>
                  <div className="text-slate-600">
                    Out Tax ₹{fmt(compStats.outGst)} − ITC ₹{fmt(compStats.inGst)} = Net ₹{fmt(Math.max(0, compStats.netPayable))}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={busy} onClick={() => runGspAction("gstr3b_fetch")} className="rounded-lg border border-indigo-200 bg-white px-3 py-1.5 font-semibold text-[#4c3cce]">
                      Fetch GSTR-3B via API
                    </button>
                    <button type="button" disabled={busy} onClick={() => runGspAction("gstr3b_save", { payload: { outTax: compStats.outGst, itc: compStats.inGst } })} className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 font-semibold text-emerald-800">
                      Save GSTR-3B
                    </button>
                    <button type="button" disabled={busy} onClick={() => runGspAction("gstr3b_file", { filingMode: "EVC" })} className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white">
                      File GSTR-3B (EVC)
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {returnTab === "gstr1" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">GSTR-1 Outward Supplies ({retPeriod})</h3>
                  <p className="text-xs text-slate-500">
                    {salesVouchers.length} Invoices ({compStats.b2bCount} B2B • {compStats.b2cCount} B2C) • Taxable ₹{fmt(compStats.outTaxable)} • GST ₹{fmt(compStats.outGst)}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-semibold cursor-pointer">
                    <input type="checkbox" checked={iffMode} onChange={(e) => setIffMode(e.target.checked)} />
                    IFF Mode
                  </label>
                  <button
                    type="button"
                    onClick={() => downloadJsonFile(`GSTR1_${currentEntity?.gstin || "BOOKS"}_${retPeriod}.json`, cleanBooksGstr1Json)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3.5 py-1.5 font-semibold text-white hover:bg-[#3f31b8]"
                  >
                    <Download className="h-3.5 w-3.5" /> Download GSTR-1 JSON
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => runGspAction("gstr1_fetch")}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Fetch GSTR-1 API
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => runGspAction("gstr1_save", { payload: cleanBooksGstr1Json })}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 font-semibold text-slate-700"
                  >
                    Save to Portal
                  </button>
                </div>
              </div>
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                    <tr>
                      <th className="px-3 py-2.5">Invoice No.</th>
                      <th className="px-3 py-2.5">Date</th>
                      <th className="px-3 py-2.5">Customer / Party</th>
                      <th className="px-3 py-2.5">GSTIN</th>
                      <th className="px-3 py-2.5">Section</th>
                      <th className="px-3 py-2.5 text-right">Taxable ₹</th>
                      <th className="px-3 py-2.5 text-right">GST ₹</th>
                      <th className="px-3 py-2.5 text-right">Total ₹</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {salesVouchers.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-6 text-center text-slate-400">No Sales invoices recorded yet.</td>
                      </tr>
                    ) : (
                      salesVouchers.map((v) => {
                        const isB2b = (v.party_gstin || "").trim().length === 15;
                        return (
                          <tr key={v.id} className="hover:bg-slate-50">
                            <td className="px-3 py-2 font-mono font-bold text-[#4c3cce]">{v.voucher_number}</td>
                            <td className="px-3 py-2 font-mono text-slate-600">{v.posting_date}</td>
                            <td className="px-3 py-2 font-semibold text-slate-900">{v.party_name || "Walk-in"}</td>
                            <td className="px-3 py-2 font-mono text-[11px]">{v.party_gstin || "Unregistered"}</td>
                            <td className="px-3 py-2">
                              <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${isB2b ? "bg-indigo-100 text-[#4c3cce]" : "bg-slate-100 text-slate-600"}`}>
                                {isB2b ? "B2B" : "B2CS"}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right font-mono">₹{fmt(Number(v.taxable_amount || 0))}</td>
                            <td className="px-3 py-2 text-right font-mono">₹{fmt(Number(v.gst_amount || 0))}</td>
                            <td className="px-3 py-2 text-right font-mono font-bold">₹{fmt(Number(v.total_amount || 0))}</td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {returnTab === "gstr2" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">GSTR-2 (2A / 2B Inward Purchase ITC Register)</h3>
                  <p className="text-xs text-slate-500">Purchase Bills &amp; Input Tax Credit recorded in books ({purchaseVouchers.length} bills)</p>
                </div>
                <button
                  type="button"
                  onClick={() => downloadJsonFile(`GSTR2B_BOOKS_${currentEntity?.gstin || "CO"}_${retPeriod}.json`, { purchases: purchaseVouchers })}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3.5 py-1.5 text-xs font-semibold text-white"
                >
                  <Download className="h-3.5 w-3.5" /> Export Books Inward JSON
                </button>
              </div>
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                    <tr>
                      <th className="px-3 py-2.5">Voucher / Supplier Bill</th>
                      <th className="px-3 py-2.5">Date</th>
                      <th className="px-3 py-2.5">Vendor &amp; GSTIN</th>
                      <th className="px-3 py-2.5 text-right">Taxable ₹</th>
                      <th className="px-3 py-2.5 text-right">Input ITC ₹</th>
                      <th className="px-3 py-2.5 text-right">Total ₹</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {purchaseVouchers.length === 0 ? (
                      <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No Purchase bills yet.</td></tr>
                    ) : (
                      purchaseVouchers.map((v) => (
                        <tr key={v.id} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-mono font-bold text-[#4c3cce]">{v.voucher_number} {v.supplier_invoice_no ? `(${v.supplier_invoice_no})` : ""}</td>
                          <td className="px-3 py-2 font-mono text-slate-600">{v.posting_date}</td>
                          <td className="px-3 py-2 font-semibold">{v.party_name} <span className="font-mono text-[10px] text-slate-500">{v.party_gstin}</span></td>
                          <td className="px-3 py-2 text-right font-mono">₹{fmt(Number(v.taxable_amount || 0))}</td>
                          <td className="px-3 py-2 text-right font-mono text-emerald-700 font-semibold">₹{fmt(Number(v.gst_amount || 0))}</td>
                          <td className="px-3 py-2 text-right font-mono font-bold">₹{fmt(Number(v.total_amount || 0))}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {returnTab === "gstr3b" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">GSTR-3B Monthly Tax Summary ({retPeriod})</h3>
                  <p className="text-xs text-slate-500">Table 3.1 Outward Liability vs Table 4 Eligible ITC</p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    downloadJsonFile(`GSTR3B_${currentEntity?.gstin || "BOOKS"}_${retPeriod}.json`, {
                      gstin: currentEntity?.gstin || "",
                      ret_period: retPeriod,
                      sup_details: { osup_det: { txval: compStats.outTaxable, gst: compStats.outGst } },
                      itc_elg: { itc_net: compStats.inGst },
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3.5 py-1.5 text-xs font-semibold text-white"
                >
                  <Download className="h-3.5 w-3.5" /> Download GSTR-3B JSON
                </button>
              </div>
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                    <tr>
                      <th className="px-3 py-2.5">GSTR-3B Table</th>
                      <th className="px-3 py-2.5 text-right">Taxable ₹</th>
                      <th className="px-3 py-2.5 text-right">Tax / ITC ₹</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    <tr>
                      <td className="px-3 py-2.5 font-semibold">3.1(a) Outward Taxable Supplies</td>
                      <td className="px-3 py-2.5 text-right font-mono">₹{fmt(compStats.outTaxable)}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-rose-700 font-bold">₹{fmt(compStats.outGst)}</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2.5 font-semibold">4(A) Eligible Input Tax Credit</td>
                      <td className="px-3 py-2.5 text-right font-mono">₹{fmt(compStats.inTaxable)}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-emerald-700 font-bold">₹{fmt(compStats.inGst)}</td>
                    </tr>
                    <tr className="bg-indigo-50/50">
                      <td className="px-3 py-2.5 font-bold text-[#4c3cce]">Net Tax Payable / Excess Credit</td>
                      <td className="px-3 py-2.5 text-right font-mono">—</td>
                      <td className="px-3 py-2.5 text-right font-mono font-extrabold text-[#4c3cce]">₹{fmt(Math.abs(compStats.netPayable))}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {returnTab === "other_returns" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Profile-Enabled Returns (4, CMP-08, 5, 6, 7, 8, 9, 9A, 9B, 9C)</h3>
                  <p className="text-slate-500">Select Taxpayer Profile to enable matching GST returns automatically.</p>
                </div>
                <div className="flex gap-2">
                  <select
                    value={taxpayerProfile}
                    onChange={(e) => setTaxpayerProfile(e.target.value as GstTaxpayerProfileType)}
                    className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-semibold"
                  >
                    <option value="REGULAR">Regular Taxpayer (GSTR-9 / 9C)</option>
                    <option value="QRMP">QRMP (IFF / 9 / 9C)</option>
                    <option value="COMPOSITION">Composition Scheme (CMP-08 / GSTR-4 / 9A)</option>
                    <option value="TDS_DEDUCTOR">TDS Deductor Sec 51 (GSTR-7)</option>
                    <option value="ECOM_OPERATOR">E-Commerce Operator (GSTR-8 / 9B)</option>
                    <option value="ISD">ISD (GSTR-6)</option>
                    <option value="NRTP">NRTP (GSTR-5)</option>
                  </select>
                  {taxpayerProfile === "COMPOSITION" && (
                    <select value={String(compRatePct)} onChange={(e) => setCompRatePct(Number(e.target.value))} className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-semibold">
                      <option value="1">1% Trader/Mfg</option>
                      <option value="5">5% Restaurant</option>
                      <option value="6">6% Service</option>
                    </select>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {[
                  { code: "GSTR9", title: "GSTR-9 Annual Return", profiles: ["REGULAR", "QRMP"], val: compStats.outGst, due: "31st Dec" },
                  { code: "GSTR9C", title: "GSTR-9C Audit Recon", profiles: ["REGULAR", "QRMP"], val: compStats.outTaxable, due: "31st Dec (>5Cr)" },
                  { code: "CMP08", title: "CMP-08 Quarterly", profiles: ["COMPOSITION"], val: (compStats.outTaxable * compRatePct) / 400, due: "18th" },
                  { code: "GSTR4", title: "GSTR-4 Annual Composition", profiles: ["COMPOSITION"], val: (compStats.outTaxable * compRatePct) / 100, due: "30th Apr" },
                  { code: "GSTR9A", title: "GSTR-9A Composition Annual", profiles: ["COMPOSITION"], val: (compStats.outTaxable * compRatePct) / 100, due: "Annual" },
                  { code: "GSTR7", title: "GSTR-7 TDS Return (2%)", profiles: ["TDS_DEDUCTOR"], val: compStats.outTaxable * 0.02, due: "10th" },
                  { code: "GSTR8", title: "GSTR-8 ECO TCS (0.5%)", profiles: ["ECOM_OPERATOR"], val: compStats.outTaxable * 0.005, due: "10th" },
                  { code: "GSTR9B", title: "GSTR-9B ECO Annual", profiles: ["ECOM_OPERATOR"], val: compStats.outTaxable * 0.005, due: "31st Dec" },
                  { code: "GSTR6", title: "GSTR-6 ISD Return", profiles: ["ISD"], val: compStats.inGst, due: "13th" },
                  { code: "GSTR5", title: "GSTR-5 NRTP Return", profiles: ["NRTP"], val: compStats.outGst, due: "13th" },
                ]
                  .filter((r) => r.profiles.includes(taxpayerProfile))
                  .map((r) => (
                    <div key={r.code} className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 flex flex-col justify-between gap-2">
                      <div>
                        <div className="flex justify-between">
                          <span className="font-bold text-slate-900">{r.title}</span>
                          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">{r.due}</span>
                        </div>
                        <div className="text-sm font-mono font-bold text-[#4c3cce] mt-1">₹{fmt(r.val)}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => downloadJsonFile(`${r.code}_${currentEntity?.gstin || "BOOKS"}.json`, { form: r.code, turnover: compStats.outTaxable, computed: Number(r.val.toFixed(2)) })}
                        className="rounded-lg border border-indigo-200 bg-white px-3 py-1.5 font-semibold text-[#4c3cce] hover:bg-indigo-50"
                      >
                        Download {r.code}.json
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== 3. GST RECONCILIATION (RETURN RECON | LEDGER RECON) ==================== */}
      {section === "reconciliation" && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2 bg-slate-100 p-1.5 rounded-xl border border-slate-200 w-fit text-xs">
            <button
              type="button"
              onClick={() => setReconTab("return_recon")}
              className={`rounded-lg px-3.5 py-1.5 font-semibold transition ${
                reconTab === "return_recon" ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600"
              }`}
            >
              Return Reconciliation (GSTR-1 / 2B / 3B)
            </button>
            <button
              type="button"
              onClick={() => setReconTab("ledger_recon")}
              className={`rounded-lg px-3.5 py-1.5 font-semibold transition ${
                reconTab === "ledger_recon" ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600"
              }`}
            >
              Ledger Reconciliation (Credit / Cash / Liability via API)
            </button>
          </div>

          {reconTab === "return_recon" && (
            <div className="space-y-4">
              <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">GSTR-1 Return Reconciliation (Fetch via API + Books Match)</h3>
                    <p className="text-xs text-slate-500">Fetch GSTR-1 directly via GSP API or upload `.json` to reconcile Sales Books vs Portal R1 vs 3B.</p>
                  </div>
                  <div className="flex flex-wrap gap-2 text-xs">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => runGspAction("gstr1_fetch")}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3.5 py-1.5 font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> Fetch GSTR-1 via API
                    </button>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 font-semibold text-slate-700">
                      <Upload className="h-3.5 w-3.5 text-[#4c3cce]" /> Upload GSTR-1.json
                      <input
                        type="file"
                        accept=".json,application/json"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void f.text().then(setPortalGstr1Json);
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={busy || !portalGstr1Json.trim()}
                      onClick={() => runImportReconcile("GSTR1", portalGstr1Json, false, setGstr1ReconResult)}
                      className="rounded-lg bg-emerald-600 px-3.5 py-1.5 font-semibold text-white disabled:opacity-50"
                    >
                      Run GSTR-1 Recon
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                    <div className="text-[10px] font-bold text-slate-500 uppercase">Books Outward Sales</div>
                    <div className="text-lg font-extrabold font-mono text-slate-900">₹{fmt(compStats.outTaxable)}</div>
                    <div className="text-[11px] text-slate-500">{salesVouchers.length} invoices • GST ₹{fmt(compStats.outGst)}</div>
                  </div>
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5">
                    <div className="text-[10px] font-bold text-[#4c3cce] uppercase">Portal GSTR-1 Invoices</div>
                    <div className="text-lg font-extrabold font-mono text-[#4c3cce]">
                      {parsedPortalGstr1Map.size > 0 ? `${parsedPortalGstr1Map.size} Loaded` : "Ready to Fetch / Upload"}
                    </div>
                    <div className="text-[11px] text-slate-600">
                      Matched: {salesVouchers.filter((v) => parsedPortalGstr1Map.has(v.voucher_number.toUpperCase())).length} / {salesVouchers.length}
                    </div>
                  </div>
                  <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5">
                    <div className="text-[10px] font-bold text-amber-800 uppercase">GSTR-1 vs 3B Difference</div>
                    <div className="text-lg font-extrabold font-mono text-amber-900">
                      ₹{fmt(Number(compliance?.preparedGstr9?.gstr1Vs3bDiff ?? 0))}
                    </div>
                    <div className="text-[11px] text-amber-800">
                      {Number(compliance?.preparedGstr9?.gstr1Vs3bDiff ?? 0) === 0 ? "Reconciled ✓" : "Mismatch Detected"}
                    </div>
                  </div>
                </div>

                <textarea
                  rows={2}
                  value={portalGstr1Json}
                  onChange={(e) => setPortalGstr1Json(e.target.value)}
                  placeholder='API fetched or uploaded GSTR-1 JSON appears here...'
                  className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-[11px]"
                />

                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                      <tr>
                        <th className="px-3 py-2.5">Voucher No.</th>
                        <th className="px-3 py-2.5">Date</th>
                        <th className="px-3 py-2.5">Party &amp; GSTIN</th>
                        <th className="px-3 py-2.5 text-right">Books ₹</th>
                        <th className="px-3 py-2.5 text-right">Portal GSTR-1 ₹</th>
                        <th className="px-3 py-2.5 text-right">Diff ₹</th>
                        <th className="px-3 py-2.5 text-center">Match Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {salesVouchers.map((v) => {
                        const pHit = parsedPortalGstr1Map.get(v.voucher_number.toUpperCase());
                        const bVal = Number(v.total_amount || 0);
                        const pVal = pHit?.taxable ?? 0;
                        const diff = pHit ? Number((bVal - pVal).toFixed(2)) : 0;
                        const status = !portalGstr1Json.trim()
                          ? "BOOKS READY"
                          : !pHit
                            ? "NOT IN PORTAL"
                            : Math.abs(diff) <= 1
                              ? "MATCHED ✓"
                              : "MISMATCH";
                        return (
                          <tr key={v.id} className="hover:bg-slate-50">
                            <td className="px-3 py-2 font-mono font-bold text-[#4c3cce]">{v.voucher_number}</td>
                            <td className="px-3 py-2 font-mono text-slate-600">{v.posting_date}</td>
                            <td className="px-3 py-2 font-semibold">{v.party_name} <span className="font-mono text-[10px] text-slate-500">{v.party_gstin}</span></td>
                            <td className="px-3 py-2 text-right font-mono">₹{fmt(bVal)}</td>
                            <td className="px-3 py-2 text-right font-mono">{pHit ? `₹${fmt(pVal)}` : "—"}</td>
                            <td className="px-3 py-2 text-right font-mono font-bold">{pHit ? `₹${fmt(diff)}` : "—"}</td>
                            <td className="px-3 py-2 text-center">
                              <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${status === "MATCHED ✓" ? "bg-emerald-100 text-emerald-800" : status === "BOOKS READY" ? "bg-indigo-50 text-[#4c3cce]" : "bg-rose-100 text-rose-800"}`}>
                                {status}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {gstr1ReconResult && (
                  <pre className="max-h-40 overflow-auto rounded-lg border border-emerald-200 bg-emerald-50 p-3 font-mono text-[11px] text-emerald-900">
                    {JSON.stringify(gstr1ReconResult, null, 2)}
                  </pre>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">GSTR-2B / 2A ITC Return Reconciliation (Purchase Books vs Portal)</h3>
                    <p className="text-xs text-slate-500">Fetch GSTR-2B via API or upload JSON to verify eligible ITC and auto-post missing purchase bills.</p>
                  </div>
                  <div className="flex flex-wrap gap-2 text-xs">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => runGspAction("gstr2b_fetch")}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3.5 py-1.5 font-semibold text-white disabled:opacity-50"
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> Fetch GSTR-2B via API
                    </button>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 font-semibold text-slate-700">
                      <Upload className="h-3.5 w-3.5 text-[#4c3cce]" /> Upload 2B/2A JSON
                      <input
                        type="file"
                        accept=".json,application/json"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void f.text().then(setPortalGstr2Json);
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={busy || !portalGstr2Json.trim()}
                      onClick={() => runImportReconcile("GSTR2B", portalGstr2Json, autoPostMissing, setGstr2ReconResult)}
                      className="rounded-lg bg-emerald-600 px-3.5 py-1.5 font-semibold text-white disabled:opacity-50"
                    >
                      Reconcile 2B ITC
                    </button>
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input type="checkbox" checked={autoPostMissing} onChange={(e) => setAutoPostMissing(e.target.checked)} />
                  Auto-post missing supplier bills into Purchase Books
                </label>
                <textarea
                  rows={2}
                  value={portalGstr2Json}
                  onChange={(e) => setPortalGstr2Json(e.target.value)}
                  placeholder="API fetched or uploaded GSTR-2B / 2A JSON..."
                  className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-[11px]"
                />
                {gstr2ReconResult && (
                  <pre className="max-h-48 overflow-auto rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-[11px] font-mono text-emerald-950">
                    {JSON.stringify(gstr2ReconResult, null, 2)}
                  </pre>
                )}
              </div>
            </div>
          )}

          {reconTab === "ledger_recon" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    GST Ledger Reconciliation (Portal API Ledgers vs Books GL Ledgers)
                  </h3>
                  <p className="text-slate-500">
                    Fetch Electronic Credit, Cash &amp; Liability Ledgers via API and compare directly against GL 120100, 120200 &amp; 210100.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => runGspAction("gst_ledgers_fetch", { ledgerType: "ALL" })}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3.5 py-1.5 font-semibold text-white disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Fetch All GST Ledgers via API
                  </button>
                  <button
                    type="button"
                    disabled={busy || !ledgerJsonText.trim()}
                    onClick={() => runImportReconcile(ledgerTab, ledgerJsonText, true, setLedgerImportResult)}
                    className="rounded-lg bg-emerald-600 px-3.5 py-1.5 font-semibold text-white disabled:opacity-50"
                  >
                    Sync Difference to Books GL
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                    <tr>
                      <th className="px-4 py-2.5">GST Portal Ledger</th>
                      <th className="px-4 py-2.5">Mapped Books GL</th>
                      <th className="px-4 py-2.5 text-right">Books Balance ₹</th>
                      <th className="px-4 py-2.5 text-center">Portal Sync Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    <tr>
                      <td className="px-4 py-2.5 font-semibold text-slate-900">Electronic Credit Ledger (ITC)</td>
                      <td className="px-4 py-2.5 font-mono text-slate-600">120100 — GST Credit Ledger</td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold text-emerald-700">₹{fmt(compStats.inGst)}</td>
                      <td className="px-4 py-2.5 text-center">
                        <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                          {apiFetchSummary?.action === "gst_ledgers_fetch" ? "API SYNCED ✓" : "READY TO FETCH"}
                        </span>
                      </td>
                    </tr>
                    <tr>
                      <td className="px-4 py-2.5 font-semibold text-slate-900">Electronic Cash Ledger (PMT-06)</td>
                      <td className="px-4 py-2.5 font-mono text-slate-600">120200 — GST Cash Ledger</td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold">₹{fmt(Math.max(0, compStats.netPayable))}</td>
                      <td className="px-4 py-2.5 text-center">
                        <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                          {apiFetchSummary?.action === "gst_ledgers_fetch" ? "API SYNCED ✓" : "READY TO FETCH"}
                        </span>
                      </td>
                    </tr>
                    <tr>
                      <td className="px-4 py-2.5 font-semibold text-slate-900">Electronic Liability Ledger</td>
                      <td className="px-4 py-2.5 font-mono text-slate-600">210100 — GST Liability Ledger</td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold text-rose-700">₹{fmt(compStats.outGst)}</td>
                      <td className="px-4 py-2.5 text-center">
                        <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                          {apiFetchSummary?.action === "gst_ledgers_fetch" ? "API SYNCED ✓" : "READY TO FETCH"}
                        </span>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              {ledgerImportResult && (
                <pre className="max-h-40 overflow-auto rounded-lg border border-emerald-200 bg-emerald-50 p-3 font-mono text-[11px]">
                  {JSON.stringify(ledgerImportResult, null, 2)}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      {/* ==================== 4. GST ELECTRONIC LEDGERS (CREDIT | CASH | LIABILITY) ==================== */}
      {section === "ledgers" && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">GST Electronic Ledgers &amp; PMT-06 Sync</h3>
              <p className="text-xs text-slate-500">Switch cleanly between Electronic Credit Ledger, Electronic Cash Ledger, and Liability Ledger.</p>
            </div>
            <div className="flex flex-wrap gap-1.5 bg-slate-100 p-1 rounded-lg text-xs">
              {(
                [
                  ["CREDIT_LEDGER", "Electronic Credit Ledger (ITC)"],
                  ["CASH_LEDGER", "Electronic Cash Ledger"],
                  ["LIABILITY_LEDGER", "Electronic Liability Ledger"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setLedgerTab(id)}
                  className={`rounded-md px-3 py-1.5 font-semibold transition ${
                    ledgerTab === id ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className={`rounded-xl border p-4 ${ledgerTab === "CREDIT_LEDGER" ? "border-[#4c3cce] bg-indigo-50/70" : "border-slate-200 bg-slate-50"}`}>
              <div className="text-[10px] font-bold text-[#4c3cce] uppercase">Electronic Credit Ledger (Books ITC)</div>
              <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">₹{fmt(compStats.inGst)}</div>
              <div className="text-[11px] text-slate-500">Eligible IGST ₹{fmt(compStats.inIgst)} • CGST ₹{fmt(compStats.inCgst)} • SGST ₹{fmt(compStats.inSgst)}</div>
            </div>
            <div className={`rounded-xl border p-4 ${ledgerTab === "CASH_LEDGER" ? "border-[#4c3cce] bg-indigo-50/70" : "border-slate-200 bg-slate-50"}`}>
              <div className="text-[10px] font-bold text-emerald-700 uppercase">Electronic Cash Ledger (PMT-06)</div>
              <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">₹{fmt(Math.max(0, compStats.netPayable))}</div>
              <div className="text-[11px] text-slate-500">Required net cash deposit after ITC offset</div>
            </div>
            <div className={`rounded-xl border p-4 ${ledgerTab === "LIABILITY_LEDGER" ? "border-[#4c3cce] bg-indigo-50/70" : "border-slate-200 bg-slate-50"}`}>
              <div className="text-[10px] font-bold text-rose-700 uppercase">Electronic Liability Register</div>
              <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">₹{fmt(compStats.outGst)}</div>
              <div className="text-[11px] text-slate-500">Output Tax Liability from Sales Invoices</div>
            </div>
          </div>

          <div className="border-t border-slate-100 pt-3 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-800">
                Import Portal {ledgerTab.replace("_", " ")} JSON into Books GL Accounts
              </span>
              <div className="flex gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 font-semibold text-slate-700">
                  <Upload className="h-3.5 w-3.5 text-[#4c3cce]" /> Upload Ledger JSON
                  <input
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void f.text().then(setLedgerJsonText);
                    }}
                  />
                </label>
                <button
                  type="button"
                  disabled={busy || !ledgerJsonText.trim()}
                  onClick={() => runImportReconcile(ledgerTab, ledgerJsonText, true, setLedgerImportResult)}
                  className="rounded-lg bg-[#4c3cce] px-3.5 py-1.5 font-semibold text-white disabled:opacity-50"
                >
                  Sync {ledgerTab.replace("_", " ")}
                </button>
              </div>
            </div>
            <textarea
              rows={2}
              value={ledgerJsonText}
              onChange={(e) => setLedgerJsonText(e.target.value)}
              placeholder='Paste GST Portal Credit / Cash / Liability Ledger JSON (e.g. {"igst": 12000, "cgst": 6000, "sgst": 6000})'
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-[11px]"
            />
            {entityGstLedgers.length > 0 && (
              <div className="text-[11px] text-slate-500">
                Linked GL Ledgers: {entityGstLedgers.map((a) => `${a.gl_code} ${a.name}`).join(" • ")}
              </div>
            )}
            {ledgerImportResult && (
              <pre className="max-h-40 overflow-auto rounded-lg border border-emerald-200 bg-emerald-50 p-3 font-mono text-[11px]">
                {JSON.stringify(ledgerImportResult, null, 2)}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* ==================== 5. E-WAY BILL (DEDICATED PERIOD TAB) ==================== */}
      {section === "eway" && (
        <div className="space-y-4 text-xs">
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  E-Way Bill Generator &amp; Period Consignments ({resolvedRange.from} to {resolvedRange.to})
                </h3>
                <p className="text-slate-500">
                  Rule 138 Mandatory above ₹50,000 • Supports Outward/Inward supplies &amp; all 4 combinations (Regular, Bill-To/Ship-To, Dispatch-From, Combined).
                </p>
              </div>
              {lastS3Url && (
                <a href={lastS3Url} target="_blank" rel="noreferrer" className="text-[#4c3cce] font-semibold underline">
                  Download Archived Pack ↗
                </a>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Supply Type</label>
                <select value={supplyType} onChange={(e) => setSupplyType(e.target.value as "O" | "I")} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold">
                  <option value="O">Outward (Sales E-Way Bill)</option>
                  <option value="I">Inward (Purchase E-Way Bill)</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Transaction Combination</label>
                <select value={transactionType} onChange={(e) => setTransactionType(e.target.value as typeof transactionType)} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold">
                  <option value="1">1 — Regular Supply</option>
                  <option value="2">2 — Bill To / Ship To</option>
                  <option value="3">3 — Bill From / Dispatch From</option>
                  <option value="4">4 — Combined (4-Party)</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Vehicle No.</label>
                <input value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value.toUpperCase())} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase" />
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">From PIN</label>
                <input value={fromPincode} onChange={(e) => setFromPincode(normalizePincode(e.target.value))} maxLength={6} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">To PIN</label>
                <input value={toPincode} onChange={(e) => setToPincode(normalizePincode(e.target.value))} maxLength={6} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Item / HSN</label>
                <div className="grid grid-cols-2 gap-1.5">
                  <input value={itemName} onChange={(e) => setItemName(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1.5" />
                  <input value={hsnCode} onChange={(e) => setHsnCode(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || !isValidIndianPincode(fromPincode) || !isValidIndianPincode(toPincode)}
                onClick={() => runGspAction("ewaybill_generate")}
                className="rounded-lg bg-[#4c3cce] px-4 py-2 font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
              >
                Generate E-Way Bill (API)
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadJsonFile(`EWB_BULK_${currentEntity?.gstin || "CO"}_${resolvedRange.from}_to_${resolvedRange.to}.json`, {
                    version: "1.0.0621",
                    period: resolvedRange,
                    billLists: [...salesVouchers, ...purchaseVouchers].map((v) => ({
                      supplyType: v.voucher_type === "SALES" ? "O" : "I",
                      docNo: v.voucher_number,
                      docDate: v.posting_date.split("-").reverse().join("/"),
                      toGstin: v.party_gstin || "URP",
                      totalValue: Number(v.taxable_amount || 0),
                      totInvValue: Number(v.total_amount || 0),
                      vehicleNo,
                    })),
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3.5 py-2 font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" /> Download Period EWB JSON
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => runGspAction("ewaybill_agent_scan")}
                className="rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2 font-semibold text-[#4c3cce]"
              >
                Check 24h Cancel / 8h Extend Window
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-3">
            <h4 className="font-bold text-slate-900">
              Invoices in Selected Period ({salesVouchers.length + purchaseVouchers.length}) — 1-Click EWB Generate
            </h4>
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                  <tr>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Voucher No.</th>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Party &amp; GSTIN</th>
                    <th className="px-3 py-2 text-right">Invoice Total ₹</th>
                    <th className="px-3 py-2 text-center">Rule 138 Status</th>
                    <th className="px-3 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {[...salesVouchers, ...purchaseVouchers].length === 0 ? (
                    <tr><td colSpan={7} className="px-4 py-5 text-center text-slate-400">No invoices found in {resolvedRange.from} to {resolvedRange.to}.</td></tr>
                  ) : (
                    [...salesVouchers, ...purchaseVouchers].map((v) => {
                      const amt = Number(v.total_amount || 0);
                      const mandatory = amt >= 50000;
                      return (
                        <tr key={v.id} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-semibold">{v.voucher_type}</td>
                          <td className="px-3 py-2 font-mono font-bold text-[#4c3cce]">{v.voucher_number}</td>
                          <td className="px-3 py-2 font-mono text-slate-600">{v.posting_date}</td>
                          <td className="px-3 py-2">{v.party_name} <span className="font-mono text-[10px] text-slate-500">{v.party_gstin}</span></td>
                          <td className="px-3 py-2 text-right font-mono font-bold">₹{fmt(amt)}</td>
                          <td className="px-3 py-2 text-center">
                            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${mandatory ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600"}`}>
                              {mandatory ? "Mandatory >=₹50k" : "Optional (<₹50k)"}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                runGspAction("ewaybill_generate", {
                                  supplyType: v.voucher_type === "SALES" ? "O" : "I",
                                  docNo: v.voucher_number,
                                  docDate: v.posting_date.split("-").reverse().join("/"),
                                  toGstin: v.party_gstin || currentEntity?.gstin,
                                  toTrdName: v.party_name,
                                  taxableAmount: Number(v.taxable_amount || 0),
                                  totInvValue: amt,
                                })
                              }
                              className="rounded bg-[#4c3cce] px-2.5 py-1 text-[11px] font-semibold text-white"
                            >
                              Generate EWB
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== 6. E-INVOICING IRN (DEDICATED PERIOD TAB) ==================== */}
      {section === "einvoice" && (
        <div className="space-y-4 text-xs">
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  E-Invoicing IRN &amp; Signed QR ({resolvedRange.from} to {resolvedRange.to})
                </h3>
                <p className="text-slate-500">
                  NIC IRP Schema v1.1 for B2B, Export &amp; SEZ Supplies in the selected Period (Click Generate to save IRP Credentials or run).
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => runGspAction("einvoice_generate", { taxableAmount: compStats.outTaxable || 10000 })}
                  className="rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  Generate Custom E-Invoice IRN (API)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadJsonFile(
                      `EINVOICE_PERIOD_${currentEntity?.gstin || "CO"}_${resolvedRange.from}_to_${resolvedRange.to}.json`,
                      { schema: "NIC_IRP_1.1", period: resolvedRange, invoices: salesVouchers.filter((v) => (v.party_gstin || "").trim().length === 15) }
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3.5 py-2 font-semibold text-slate-700"
                >
                  <Download className="h-3.5 w-3.5" /> Download Period IRP JSON
                </button>
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                  <tr>
                    <th className="px-3 py-2">Sales Invoice</th>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Buyer &amp; GSTIN</th>
                    <th className="px-3 py-2 text-right">Taxable ₹</th>
                    <th className="px-3 py-2 text-right">GST ₹</th>
                    <th className="px-3 py-2 text-right">Invoice Total ₹</th>
                    <th className="px-3 py-2 text-right">Generate IRN</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {salesVouchers.length === 0 ? (
                    <tr><td colSpan={7} className="px-4 py-5 text-center text-slate-400">No B2B/Export sales invoices in {resolvedRange.from} to {resolvedRange.to}.</td></tr>
                  ) : (
                    salesVouchers.map((v) => (
                      <tr key={v.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-mono font-bold text-[#4c3cce]">{v.voucher_number}</td>
                        <td className="px-3 py-2 font-mono text-slate-600">{v.posting_date}</td>
                        <td className="px-3 py-2 font-semibold">{v.party_name} <span className="font-mono text-[10px] text-slate-500">{v.party_gstin || "B2C/Export"}</span></td>
                        <td className="px-3 py-2 text-right font-mono">₹{fmt(Number(v.taxable_amount || 0))}</td>
                        <td className="px-3 py-2 text-right font-mono">₹{fmt(Number(v.gst_amount || 0))}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold">₹{fmt(Number(v.total_amount || 0))}</td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              runGspAction("einvoice_generate", {
                                docNo: v.voucher_number,
                                docDate: v.posting_date.split("-").reverse().join("/"),
                                toGstin: v.party_gstin || currentEntity?.gstin,
                                toTrdName: v.party_name,
                                taxableAmount: Number(v.taxable_amount || 0),
                                totInvValue: Number(v.total_amount || 0),
                              })
                            }
                            className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                          >
                            Generate IRN
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== 6. LIVE GSTIN CHECK & PORTAL CONNECT ==================== */}
      {section === "verify_rules" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-3">
            <h3 className="text-sm font-bold text-slate-900">Live GSTIN Verification (1Z / 2Z Checksum Auto-Complete)</h3>
            <div className="flex flex-wrap items-start gap-2">
              <div className="flex-1 min-w-[200px]">
                <GstSmartInput
                  value={gstinVerifyInput}
                  knownParties={parties}
                  onChange={(v) => setGstinVerifyInput(v)}
                  placeholder="Enter State+PAN (e.g. 07AAACH7409R -> auto 1Z+Check)"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase text-xs"
                />
              </div>
              <button type="button" disabled={busy} onClick={() => handleLookupGstin("local")} className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 font-semibold text-[#4c3cce]">
                Auto-Fetch
              </button>
              <button type="button" disabled={busy} onClick={() => handleLookupGstin("api")} className="rounded-lg bg-[#4c3cce] px-3 py-2 font-semibold text-white">
                API Key
              </button>
            </div>
            {gstinVerifyResult && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1">
                <div className="font-bold text-slate-900">{String(gstinVerifyResult.tradeName || gstinVerifyResult.legalName || gstinVerifyInput)}</div>
                <div className="text-slate-600">{String(gstinVerifyResult.address || gstinVerifyResult.stateName || "")}</div>
                <div className="font-semibold text-emerald-700">{String(gstinVerifyResult.status || gstinVerifyResult.error || "")}</div>
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-2.5">
            <h3 className="text-sm font-bold text-slate-900">Official GSTN Portals &amp; Monthly Due Dates</h3>
            {[
              { name: "GST Common Portal (GSTR-1 / 2B / 3B / 9)", url: "https://services.gst.gov.in/services/login", due: "11th / 14th / 20th / 31st Dec" },
              { name: "NIC E-Invoice IRP Portal (IRN & QR)", url: "https://einvoice1.gst.gov.in/", due: "Turnover >= ₹5 Cr" },
              { name: "NIC E-Way Bill Portal", url: "https://ewaybillgst.gov.in/", due: "Consignment > ₹50,000" },
            ].map((p) => (
              <div key={p.name} className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                <div>
                  <div className="font-semibold text-slate-900">{p.name}</div>
                  <div className="text-[10px] text-slate-500">{p.due}</div>
                </div>
                <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded bg-[#4c3cce] px-2.5 py-1 text-[11px] font-semibold text-white">
                  Open <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            ))}
          </div>
        </div>
      )}

      {apiFeedback && (
        <div className="bg-white border border-slate-200 rounded-xl p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-emerald-700 flex items-center gap-1.5">
              <CheckCircle2 className="h-4 w-4" /> GSP / E-Way Result Ready
            </span>
            <button type="button" onClick={() => setShowRawDebug((v) => !v)} className="text-[#4c3cce] font-semibold hover:underline">
              {showRawDebug ? "Hide Technical JSON" : "View Technical JSON"}
            </button>
          </div>
          {showRawDebug && (
            <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-slate-900 p-3 text-[11px] text-emerald-300">
              {JSON.stringify(apiFeedback, null, 2)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
