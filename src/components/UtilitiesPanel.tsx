"use client";

import { useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Copy,
  Download,
  FileJson,
  FileSpreadsheet,
  MapPin,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Truck,
  Upload,
  Wrench,
} from "lucide-react";
import type { Entity, InventoryItem } from "@/db/schema";
import type { ContainerBundleDraft } from "@/lib/container-bundle-parser";
import type { SemanticItemMappingResult } from "@/lib/item-semantic-mapper";
import {
  buildNicBoeEwayBillJson,
  ICD_PORT_DIRECTORY,
  validateNicBoeEwayJson,
  type NicEwayBillPayload,
} from "@/lib/eway-boe-json";

interface EditableEwayRow {
  itemNo: number;
  productName: string;
  productDesc: string;
  hsnCode: string;
  quantity: number;
  qtyUnit: string;
  taxableAmount: number;
  igstRate: number;
  matchedMasterId: string | null;
  confidence: number;
  method: string;
}

export interface UtilitiesPanelProps {
  tenantId: string;
  entities: Entity[];
  selectedEntityId: string;
  onSelectEntityId: (id: string) => void;
  inventoryItems: InventoryItem[];
  onOpenCreatePurchaseWithBundle: (bundle: {
    draft: ContainerBundleDraft;
    itemMappings: SemanticItemMappingResult[];
    files: File[];
    masterAutoMap: boolean;
  }) => void;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}

function fmtInr(n: number): string {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function UtilitiesPanel({
  tenantId,
  entities,
  selectedEntityId,
  onSelectEntityId,
  inventoryItems,
  onOpenCreatePurchaseWithBundle,
  onStatus,
  onError,
}: UtilitiesPanelProps) {
  const currentEntity = useMemo(
    () => entities.find((e) => e.id === selectedEntityId) ?? entities[0] ?? null,
    [entities, selectedEntityId]
  );

  const [activeTool, setActiveTool] = useState<"boe_eway_json">("boe_eway_json");
  const [busy, setBusy] = useState(false);
  const [distanceBusy, setDistanceBusy] = useState(false);
  const [uploadedFiles, setUploadedFiles] = useState<File[]>([]);
  const [filesSummary, setFilesSummary] = useState<
    Array<{ fileName: string; role: string; sizeBytes: number; summary: string }>
  >([]);
  const [missingSignals, setMissingSignals] = useState<string[]>([]);
  const [draft, setDraft] = useState<ContainerBundleDraft | null>(null);
  const [itemMappings, setItemMappings] = useState<SemanticItemMappingResult[]>([]);
  const [masterAutoMap, setMasterAutoMap] = useState(true);
  const [showRawJson, setShowRawJson] = useState(true);
  const [taxManuallyEdited, setTaxManuallyEdited] = useState(false);

  // Editable NIC BOE E-Way Bill Header Controls
  const [docNo, setDocNo] = useState("");
  const [docDateIso, setDocDateIso] = useState("");
  const [portCode, setPortCode] = useState("INCML6");
  const [fromAddr1, setFromAddr1] = useState(ICD_PORT_DIRECTORY.INCML6.addr1);
  const [fromPlace, setFromPlace] = useState(ICD_PORT_DIRECTORY.INCML6.place);
  const [fromPincode, setFromPincode] = useState(String(ICD_PORT_DIRECTORY.INCML6.pincode));
  const [supplierName, setSupplierName] = useState("");

  const [userGstin, setUserGstin] = useState("");
  const [consigneeName, setConsigneeName] = useState("");
  const [consigneeAddress, setConsigneeAddress] = useState("");
  const [consigneePincode, setConsigneePincode] = useState("");

  const [transporterName, setTransporterName] = useState("");
  const [transporterId, setTransporterId] = useState("");
  const [vehicleNo, setVehicleNo] = useState("");
  const [transDistanceKm, setTransDistanceKm] = useState("169");
  const [fineOthValue, setFineOthValue] = useState("0");

  const [rows, setRows] = useState<EditableEwayRow[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  function seedFromParsedBundle(
    parsedDraft: ContainerBundleDraft,
    mappings: SemanticItemMappingResult[],
    defaultPayload?: NicEwayBillPayload
  ) {
    const b = defaultPayload?.billLists?.[0];
    const pk = (parsedDraft.portCode || "INCML6").trim().toUpperCase();
    const portMeta = ICD_PORT_DIRECTORY[pk] || ICD_PORT_DIRECTORY.INCML6;

    setDraft(parsedDraft);
    setItemMappings(mappings);
    setTaxManuallyEdited(false);
    setDocNo(parsedDraft.boeOrShippingBillNo || parsedDraft.invoiceNo || "");
    setDocDateIso(parsedDraft.boeOrShippingBillDate || parsedDraft.postingDate || "");
    setPortCode(pk);
    setFromAddr1(b?.fromAddr1 || parsedDraft.portHeaderAddress || portMeta.addr1);
    setFromPlace(b?.fromPlace || parsedDraft.portPlace || portMeta.place);
    setFromPincode(String(b?.fromPincode || parsedDraft.fromPincode || portMeta.pincode));
    setSupplierName(parsedDraft.partyName || b?.fromTrdName || "");

    setUserGstin((parsedDraft.consigneeGstin || currentEntity?.gstin || b?.userGstin || "").toUpperCase());
    setConsigneeName(parsedDraft.consigneeName || currentEntity?.name || b?.toTrdName || "");
    setConsigneeAddress(parsedDraft.consigneeAddress || currentEntity?.address || "");
    setConsigneePincode(String(b?.toPincode || parsedDraft.toPincode || currentEntity?.pincode || "110042"));
    setFineOthValue(String(parsedDraft.fineInr || 0));
    setTransDistanceKm(String(b?.transDistance || parsedDraft.distanceKm || 169));

    const baseTotalAv = parsedDraft.totalAssessableInr || parsedDraft.totalBasicInr || 0;
    const baseNonCreditDuty =
      (parsedDraft.bcdInr || 0) + (parsedDraft.swsInr || 0) + (parsedDraft.caidcOrOtherDutyInr || 0);
    const expectedSum = Number((baseTotalAv + baseNonCreditDuty).toFixed(2));
    const rawLineBases = parsedDraft.lines.map((l) => {
      const lineAv = l.assessableValueInr || l.basicAmountInr || 0;
      const share = baseTotalAv > 0 ? lineAv / baseTotalAv : 1 / Math.max(1, parsedDraft.lines.length);
      const explicitDuty = (l.bcdAmountInr || 0) + (l.swsAmountInr || 0);
      const lineDuty = explicitDuty > 0 ? explicitDuty : Number((baseNonCreditDuty * share).toFixed(2));
      return lineAv + lineDuty;
    });
    const rawBaseSum = rawLineBases.reduce((s, x) => s + x, 0);
    const rowScale = expectedSum > 0 && rawBaseSum > 0 && Math.abs(expectedSum - rawBaseSum) > 0.5 ? expectedSum / rawBaseSum : 1;

    const mappedRows: EditableEwayRow[] = parsedDraft.lines.map((l, idx) => {
      const m = mappings[idx];
      const defaultLineTax = Number((rawLineBases[idx] * rowScale).toFixed(2));
      const taxable = b?.itemList?.[idx]?.taxableAmount ?? defaultLineTax;
      const rawBoeDesc = (parsedDraft.rawBoeDescriptions?.[idx] || l.itemName || "").trim();
      const autoName = (m?.matchedMasterItemName || l.itemName || "").trim();

      return {
        itemNo: idx + 1,
        productName: masterAutoMap ? autoName : rawBoeDesc || l.itemName,
        productDesc: rawBoeDesc || l.itemName,
        hsnCode: (l.hsnCode || "8471").replace(/\D/g, "").slice(0, 8),
        quantity: Number(l.qty || 1),
        qtyUnit: (l.unit || "PCS").toUpperCase(),
        taxableAmount: Number(Number(taxable).toFixed(2)),
        igstRate: Number(l.gstRate || 18),
        matchedMasterId: m?.matchedMasterItemId || null,
        confidence: m?.confidence || 0,
        method: m?.method || "NEW_ITEM",
      };
    });
    setRows(mappedRows);
  }

  async function handleBundleUpload(fileList: FileList | null) {
    const files = Array.from(fileList || []).filter((f) => f.size > 0);
    if (files.length === 0) return;
    setBusy(true);
    onError(null);
    try {
      const fd = new FormData();
      if (tenantId) fd.set("tenantId", tenantId);
      if (currentEntity?.id) fd.set("entityId", currentEntity.id);
      files.forEach((f) => fd.append("files", f));
      const res = await fetch("/api/accounting/container-import", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Container bundle parse failed");

      setUploadedFiles(files);
      setFilesSummary(json.filesSummary || []);
      setMissingSignals(json.missingSignals || []);
      seedFromParsedBundle(
        json.draft as ContainerBundleDraft,
        (json.itemMappings || []) as SemanticItemMappingResult[],
        json.ewayJsonPayload as NicEwayBillPayload | undefined
      );
      onStatus(
        `Make Your JSON Ready: Extracted ${json.draft?.lines?.length || 0} item(s) from BOE/Invoice/Packing List ✓`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to parse BOE documents");
    } finally {
      setBusy(false);
    }
  }

  function handleMasterAutoMapSwitch(useAuto: boolean) {
    setMasterAutoMap(useAuto);
    setRows((prev) =>
      prev.map((r, idx) => {
        const m = itemMappings[idx];
        const raw = (draft?.rawBoeDescriptions?.[idx] || draft?.lines?.[idx]?.itemName || r.productDesc).trim();
        const autoName = (m?.matchedMasterItemName || raw).trim();
        return {
          ...r,
          productName: useAuto ? autoName : raw,
        };
      })
    );
  }

  function handlePortPresetChange(nextPort: string) {
    const pk = nextPort.trim().toUpperCase();
    setPortCode(pk);
    const meta = ICD_PORT_DIRECTORY[pk];
    if (meta) {
      setFromAddr1(meta.addr1);
      setFromPlace(meta.place);
      setFromPincode(String(meta.pincode));
    }
  }

  async function handleCalcDistance() {
    const fp = fromPincode.replace(/\D/g, "").slice(0, 6);
    const tp = consigneePincode.replace(/\D/g, "").slice(0, 6);
    if (fp.length !== 6 || tp.length !== 6) {
      onError("Enter valid 6-digit Port PIN and Importer To PIN before calculating distance.");
      return;
    }
    setDistanceBusy(true);
    onError(null);
    try {
      const res = await fetch(
        `/api/gst/distance?fromPincode=${encodeURIComponent(fp)}&toPincode=${encodeURIComponent(tp)}`,
        { cache: "no-store" }
      );
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Distance lookup failed");
      if (j.distanceKm > 0) {
        setTransDistanceKm(String(Math.round(j.distanceKm)));
        onStatus(`Updated road distance ${fp} → ${tp}: ${Math.round(j.distanceKm)} km ✓`);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not calculate PIN distance");
    } finally {
      setDistanceBusy(false);
    }
  }

  const ewayPayload: NicEwayBillPayload | null = useMemo(() => {
    if (!draft || rows.length === 0) return null;
    const effectiveDraft: ContainerBundleDraft = {
      ...draft,
      portCode,
      portHeaderAddress: fromAddr1,
      portPlace: fromPlace,
      fromPincode,
      toPincode: consigneePincode,
      boeOrShippingBillNo: docNo || draft.boeOrShippingBillNo,
      boeOrShippingBillDate: docDateIso || draft.boeOrShippingBillDate,
      partyName: supplierName || draft.partyName,
      consigneeGstin: userGstin,
      consigneeName,
      consigneeAddress,
      fineInr: Number(fineOthValue) || 0,
      distanceKm: Number(transDistanceKm) || draft.distanceKm,
      rawBoeDescriptions: rows.map((r) => r.productDesc),
    };
    return buildNicBoeEwayBillJson({
      draft: effectiveDraft,
      itemNamesAndDescs: rows.map((r) => ({
        productName: r.productName,
        productDesc: r.productDesc,
        hsnCode: r.hsnCode,
        quantity: r.quantity,
        qtyUnit: r.qtyUnit,
        taxableAmount: r.taxableAmount,
        igstRate: r.igstRate,
      })),
      userGstinOverride: userGstin,
      entityNameOverride: consigneeName,
      entityAddressOverride: consigneeAddress,
      entityPincodeOverride: consigneePincode,
      transporterName,
      transporterId,
      vehicleNo,
      transDistanceKm: Number(transDistanceKm) || 169,
      preserveBoeIgstTotal: !taxManuallyEdited,
    });
  }, [
    draft,
    rows,
    portCode,
    fromAddr1,
    fromPlace,
    fromPincode,
    consigneePincode,
    docNo,
    docDateIso,
    supplierName,
    userGstin,
    consigneeName,
    consigneeAddress,
    fineOthValue,
    transDistanceKm,
    transporterName,
    transporterId,
    vehicleNo,
    taxManuallyEdited,
  ]);

  const validation = useMemo(() => {
    if (!ewayPayload) return null;
    return validateNicBoeEwayJson(ewayPayload);
  }, [ewayPayload]);

  const jsonString = useMemo(() => {
    if (!ewayPayload) return "";
    return JSON.stringify(ewayPayload, null, 2);
  }, [ewayPayload]);

  function handleDownloadJson() {
    if (!jsonString) return;
    const blob = new Blob([jsonString], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeBoE = (docNo || "BOE").replace(/[^A-Za-z0-9_-]/g, "_");
    a.href = url;
    a.download = `EWAY_BILL_${safeBoE}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onStatus(`Downloaded EWAY_BILL_${safeBoE}.json (NIC v1.0.0621 Ready for E-Way Portal Upload) ✓`);
  }

  async function handleCopyJson() {
    if (!jsonString) return;
    await navigator.clipboard.writeText(jsonString);
    onStatus("Copied NIC E-Way Bill JSON to clipboard ✓");
  }

  function handleSendToPurchaseStudio() {
    if (!draft) return;
    const enrichedDraft: ContainerBundleDraft = {
      ...draft,
      portCode,
      portHeaderAddress: fromAddr1,
      portPlace: fromPlace,
      fromPincode,
      toPincode: consigneePincode,
      boeOrShippingBillNo: docNo || draft.boeOrShippingBillNo,
      boeOrShippingBillDate: docDateIso || draft.boeOrShippingBillDate,
      partyName: supplierName || draft.partyName,
      consigneeGstin: userGstin,
      consigneeName,
      consigneeAddress,
      fineInr: Number(fineOthValue) || 0,
      distanceKm: Number(transDistanceKm) || draft.distanceKm,
      rawBoeDescriptions: rows.map((r) => r.productDesc),
    };
    const syncedMappings: SemanticItemMappingResult[] = rows.map((r, idx) => {
      const orig = itemMappings[idx];
      return {
        rawItemName: r.productDesc,
        strippedBaseName: r.productName,
        hsnCode: r.hsnCode,
        unit: r.qtyUnit,
        matchedMasterItemId: r.matchedMasterId,
        matchedMasterItemName: r.productName,
        matchedMasterUnit: orig?.matchedMasterUnit || r.qtyUnit,
        matchedMasterHsn: orig?.matchedMasterHsn || r.hsnCode,
        confidence: orig?.confidence ?? 95,
        method: orig?.method || "EXACT_CANONICAL",
        reviewStatus: orig?.reviewStatus || "AUTO_LOCKED",
        reason: `From Utilities BOE JSON (${r.productName} / GST Desc preserved)`,
        alternatives: orig?.alternatives || [],
      };
    });
    onOpenCreatePurchaseWithBundle({
      draft: enrichedDraft,
      itemMappings: syncedMappings,
      files: uploadedFiles,
      masterAutoMap,
    });
  }

  const activeBill = ewayPayload?.billLists?.[0] ?? null;

  return (
    <div className="space-y-5">
      {/* Utilities Hub Banner */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="h-11 w-11 rounded-xl bg-[#4c3cce] text-white flex items-center justify-center shrink-0 shadow-sm">
            <Wrench className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-slate-900">Accountant Utilities Workspace</h2>
              <span className="rounded-full bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                UTILITIES HUB
              </span>
            </div>
            <p className="text-xs text-slate-600 mt-0.5">
              Fast everyday GST, Customs &amp; Compliance tools — Upload BOE + Commercial Invoice + Packing List PDFs to generate official{" "}
              <code className="font-mono bg-slate-100 px-1 rounded">EWAY_BILL.json (v1.0.0621)</code> or launch directly into Purchase Voucher.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={currentEntity?.id || ""}
            onChange={(e) => onSelectEntityId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800"
          >
            {entities.map((ent) => (
              <option key={ent.id} value={ent.id}>
                {ent.name} {ent.gstin ? `(${ent.gstin})` : ""}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Tool Selector Strip */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveTool("boe_eway_json")}
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition shadow-sm ${
            activeTool === "boe_eway_json"
              ? "bg-[#4c3cce] text-white"
              : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
          }`}
        >
          <FileJson className="h-4 w-4" />
          1. Make Your JSON (For Bill of Entry → E-Way Bill)
        </button>
      </div>

      {activeTool === "boe_eway_json" && (
        <div className="space-y-4">
          {/* Upload Zone */}
          <div className="bg-white border-2 border-dashed border-indigo-300 rounded-2xl p-6 text-center space-y-3 bg-gradient-to-br from-indigo-50/40 via-white to-slate-50/40">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.xlsx,.xlsm,.xls,.csv,.json"
              onChange={(e) => void handleBundleUpload(e.target.files)}
              className="hidden"
            />
            <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-100 text-[#4c3cce]">
              {busy ? <RefreshCw className="h-6 w-6 animate-spin" /> : <Upload className="h-6 w-6" />}
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Upload BOE PDF + Commercial Invoice PDF + Packing List PDF
              </h3>
              <p className="text-xs text-slate-600 max-w-2xl mx-auto mt-1">
                Select all container files together (e.g. <strong>BE.pdf, IN.pdf, PL.pdf</strong>). System extracts Customs Duty (AV + BCD + SWS),
                IGST, HSN, Qty/UQC, Port PIN &amp; keeps <strong>Master Item Name (productName)</strong> separate from{" "}
                <strong>Exact BOE / GST Description (productDesc)</strong>.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-xl bg-[#4c3cce] px-5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-[#3f31b8] disabled:opacity-60"
              >
                <FileSpreadsheet className="h-4 w-4" />
                {busy ? "Extracting & Calculating NIC JSON..." : "Choose BOE + Invoice + Packing List Files"}
              </button>
              {draft && (
                <button
                  type="button"
                  onClick={handleSendToPurchaseStudio}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                >
                  Create Purchase Entry <ArrowRight className="h-4 w-4" />
                </button>
              )}
            </div>

            {filesSummary.length > 0 && (
              <div className="pt-2 grid grid-cols-1 sm:grid-cols-3 gap-2 text-left max-w-4xl mx-auto">
                {filesSummary.map((f, i) => (
                  <div key={i} className="rounded-lg border border-slate-200 bg-white p-2 text-[11px]">
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-bold text-slate-900 truncate">{f.fileName}</span>
                      <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-mono font-bold text-[#4c3cce]">
                        {f.role}
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-slate-600 mt-0.5">{f.summary}</div>
                  </div>
                ))}
              </div>
            )}

            {missingSignals.length > 0 && (
              <div className="text-xs text-amber-800 font-medium">{missingSignals.join(" • ")}</div>
            )}
          </div>

          {draft && activeBill && (
            <>
              {/* Top Customs & E-Way Formula KPIs */}
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                <div className="bg-white border border-slate-200 rounded-xl p-3">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Taxable (AV + BCD + SWS)</div>
                  <div className="text-base font-bold text-slate-900 font-mono">₹{fmtInr(activeBill.totalValue)}</div>
                  <div className="text-[10px] text-slate-500">
                    AV ₹{fmtInr(draft.totalAssessableInr)} • BCD ₹{fmtInr(draft.bcdInr || 0)} • SWS ₹{fmtInr(draft.swsInr || 0)}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-3">
                  <div className="text-[10px] font-bold uppercase text-slate-500">IGST Value (Customs)</div>
                  <div className="text-base font-bold text-[#4c3cce] font-mono">₹{fmtInr(activeBill.igstValue)}</div>
                  <div className="text-[10px] text-slate-500">CGST ₹0 • SGST ₹0 (Import)</div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-3">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Other / Fine (OthValue)</div>
                  <div className="text-base font-bold text-amber-700 font-mono">₹{fmtInr(activeBill.OthValue)}</div>
                  <div className="text-[10px] text-slate-500">Includes BOE Fine/Penalty</div>
                </div>
                <div className="bg-white border border-emerald-200 bg-emerald-50/40 rounded-xl p-3">
                  <div className="text-[10px] font-bold uppercase text-emerald-700">Total Inv Value (EWB)</div>
                  <div className="text-base font-bold text-emerald-950 font-mono">₹{fmtInr(activeBill.totInvValue)}</div>
                  <div className="text-[10px] text-emerald-800">Main HSN: {activeBill.mainHsnCode}</div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col justify-between">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Master Name Mode</div>
                  <div className="inline-flex rounded-lg border border-slate-300 bg-slate-50 p-0.5 text-[10px] font-bold mt-1">
                    <button
                      type="button"
                      onClick={() => handleMasterAutoMapSwitch(true)}
                      className={`flex-1 rounded-md px-2 py-1 ${
                        masterAutoMap ? "bg-[#4c3cce] text-white" : "text-slate-600"
                      }`}
                    >
                      Auto-Map
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMasterAutoMapSwitch(false)}
                      className={`flex-1 rounded-md px-2 py-1 ${
                        !masterAutoMap ? "bg-amber-600 text-white" : "text-slate-600"
                      }`}
                    >
                      Manual
                    </button>
                  </div>
                </div>
              </div>

              {/* Header Details Grid (Document, From Port URP/99, To Importer, Transporter) */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                {/* 1. BOE Document & Port (From = URP, State = 99) */}
                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5 text-xs">
                  <div className="font-bold text-slate-900 flex items-center gap-1.5 border-b border-slate-100 pb-1.5">
                    <MapPin className="h-4 w-4 text-[#4c3cce]" />
                    BOE &amp; Customs Port (From State = 99 URP)
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-0.5">
                      <span className="text-[10px] font-semibold text-slate-500">BOE Doc No (docNo)</span>
                      <input
                        value={docNo}
                        onChange={(e) => setDocNo(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="text-[10px] font-semibold text-slate-500">BOE Date (ISO)</span>
                      <input
                        type="date"
                        value={docDateIso}
                        onChange={(e) => setDocDateIso(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono"
                      />
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-0.5">
                      <span className="text-[10px] font-semibold text-slate-500">ICD / Port Code</span>
                      <select
                        value={portCode}
                        onChange={(e) => handlePortPresetChange(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono font-bold"
                      >
                        {Object.keys(ICD_PORT_DIRECTORY).map((pk) => (
                          <option key={pk} value={pk}>
                            {pk} ({ICD_PORT_DIRECTORY[pk].place})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-0.5">
                      <span className="text-[10px] font-semibold text-slate-500">Port PIN (fromPincode)</span>
                      <input
                        value={fromPincode}
                        onChange={(e) => setFromPincode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
                      />
                    </label>
                  </div>
                  <label className="block space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-500">Overseas Exporter (fromTrdName)</span>
                    <input
                      value={supplierName}
                      onChange={(e) => setSupplierName(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold"
                    />
                  </label>
                  <label className="block space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-500">Port Address (fromAddr1)</span>
                    <input
                      value={fromAddr1}
                      onChange={(e) => setFromAddr1(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                    />
                  </label>
                </div>

                {/* 2. Importer (To Party) */}
                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5 text-xs">
                  <div className="font-bold text-slate-900 flex items-center gap-1.5 border-b border-slate-100 pb-1.5">
                    <ShieldCheck className="h-4 w-4 text-emerald-600" />
                    Importer Consignee (To GSTIN &amp; Address)
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-0.5">
                      <span className="text-[10px] font-semibold text-slate-500">Importer GSTIN</span>
                      <input
                        value={userGstin}
                        onChange={(e) => setUserGstin(e.target.value.toUpperCase())}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="text-[10px] font-semibold text-slate-500">To PIN (toPincode)</span>
                      <input
                        value={consigneePincode}
                        onChange={(e) => setConsigneePincode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
                      />
                    </label>
                  </div>
                  <label className="block space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-500">Trade Name (toTrdName)</span>
                    <input
                      value={consigneeName}
                      onChange={(e) => setConsigneeName(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold"
                    />
                  </label>
                  <label className="block space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-500">Registered / Warehouse Address</span>
                    <textarea
                      rows={2}
                      value={consigneeAddress}
                      onChange={(e) => setConsigneeAddress(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                    />
                  </label>
                </div>

                {/* 3. Transporter & Part-B Details */}
                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5 text-xs">
                  <div className="font-bold text-slate-900 flex items-center justify-between border-b border-slate-100 pb-1.5">
                    <span className="inline-flex items-center gap-1.5">
                      <Truck className="h-4 w-4 text-amber-600" />
                      Transport &amp; Charges
                    </span>
                    <button
                      type="button"
                      disabled={distanceBusy}
                      onClick={() => void handleCalcDistance()}
                      className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                    >
                      {distanceBusy ? "Calculating..." : "Auto PIN Distance"}
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-0.5">
                      <span className="text-[10px] font-semibold text-slate-500">Distance (km)</span>
                      <input
                        type="number"
                        value={transDistanceKm}
                        onChange={(e) => setTransDistanceKm(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="text-[10px] font-semibold text-slate-500">Other Value (Fine ₹)</span>
                      <input
                        type="number"
                        value={fineOthValue}
                        onChange={(e) => setFineOthValue(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                      />
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-0.5">
                      <span className="text-[10px] font-semibold text-slate-500">Transporter GSTIN/ID</span>
                      <input
                        value={transporterId}
                        placeholder="Optional e.g. 07AAAC..."
                        onChange={(e) => setTransporterId(e.target.value.toUpperCase())}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="text-[10px] font-semibold text-slate-500">Vehicle No.</span>
                      <input
                        value={vehicleNo}
                        placeholder="e.g. DL1GC1234"
                        onChange={(e) => setVehicleNo(e.target.value.toUpperCase())}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono uppercase"
                      />
                    </label>
                  </div>
                  <label className="block space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-500">Transporter Name</span>
                    <input
                      value={transporterName}
                      placeholder="Optional Carrier Name"
                      onChange={(e) => setTransporterName(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                    />
                  </label>
                </div>
              </div>

              {/* Dual-Column Item List Table (productName vs productDesc) */}
              <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
                <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                      <Sparkles className="h-4 w-4 text-[#4c3cce]" />
                      NIC E-Way Bill Items ({rows.length}) — Dual Field Separation: Master Item Name (`productName`) vs Exact BOE/GST Desc (`productDesc`)
                    </h3>
                    <p className="text-[11px] text-slate-600">
                      Both records are stored distinctly inside E-Way Bill JSON and carried forward into Purchase Ledger &amp; GST reports.
                    </p>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-100 text-[10px] uppercase text-slate-600">
                      <tr>
                        <th className="py-2 px-2 text-left w-10">#</th>
                        <th className="py-2 px-2 text-left min-w-[210px]">Product Name (Actual Master Books)</th>
                        <th className="py-2 px-2 text-left min-w-[230px]">Product Description (Exact BOE / GST Text)</th>
                        <th className="py-2 px-2 text-left w-24">HSN Code</th>
                        <th className="py-2 px-2 text-right w-20">Qty</th>
                        <th className="py-2 px-2 text-center w-20">Unit</th>
                        <th className="py-2 px-2 text-right w-32">Taxable (AV+BCD+SWS)</th>
                        <th className="py-2 px-2 text-right w-20">IGST %</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {rows.map((r, idx) => (
                        <tr key={r.itemNo} className="hover:bg-indigo-50/20">
                          <td className="py-2 px-2 font-mono text-slate-500">{r.itemNo}</td>
                          <td className="py-2 px-2 space-y-1">
                            <input
                              value={r.productName}
                              list={`util-master-items-${idx}`}
                              onChange={(e) => {
                                const val = e.target.value;
                                const hit = inventoryItems.find(
                                  (it) => it.name.trim().toLowerCase() === val.trim().toLowerCase()
                                );
                                setRows((prev) =>
                                  prev.map((x, i) =>
                                    i === idx
                                      ? { ...x, productName: val, matchedMasterId: hit?.id || x.matchedMasterId }
                                      : x
                                  )
                                );
                              }}
                              className="w-full rounded border border-emerald-300 bg-emerald-50/30 px-2 py-1 font-semibold text-slate-900"
                            />
                            <datalist id={`util-master-items-${idx}`}>
                              {inventoryItems.slice(0, 120).map((it) => (
                                <option key={it.id} value={it.name} />
                              ))}
                            </datalist>
                            <div className="text-[10px] text-slate-500">
                              {r.matchedMasterId ? `Master Matched (${r.confidence}%)` : "Exact / Custom Master"}
                            </div>
                          </td>
                          <td className="py-2 px-2 space-y-1">
                            <input
                              value={r.productDesc}
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, productDesc: e.target.value } : x))
                                )
                              }
                              className="w-full rounded border border-indigo-200 bg-indigo-50/30 px-2 py-1 font-medium text-slate-900"
                            />
                            <div className="text-[10px] text-indigo-700">Verbatim BOE / Invoice GST Head</div>
                          </td>
                          <td className="py-2 px-2">
                            <input
                              value={r.hsnCode}
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, hsnCode: e.target.value.replace(/\D/g, "").slice(0, 8) } : x
                                  )
                                )
                              }
                              className="w-full rounded border border-slate-300 px-2 py-1 font-mono"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="number"
                              value={r.quantity}
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, quantity: Number(e.target.value) || 0 } : x))
                                )
                              }
                              className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-right"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              value={r.qtyUnit}
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, qtyUnit: e.target.value.toUpperCase().slice(0, 6) } : x
                                  )
                                )
                              }
                              className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-center uppercase"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="number"
                              step="0.01"
                              value={r.taxableAmount}
                              onChange={(e) => {
                                setTaxManuallyEdited(true);
                                setRows((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, taxableAmount: Number(e.target.value) || 0 } : x
                                  )
                                );
                              }}
                              className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-right font-semibold"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="number"
                              value={r.igstRate}
                              onChange={(e) => {
                                setTaxManuallyEdited(true);
                                setRows((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, igstRate: Number(e.target.value) || 0 } : x))
                                );
                              }}
                              className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-right"
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Validation + Download JSON Action Bar */}
              <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <CheckCircle2
                      className={`h-5 w-5 ${validation?.ok ? "text-emerald-600" : "text-amber-600"}`}
                    />
                    <div>
                      <div className="text-xs font-bold text-slate-900">
                        NIC E-Way Bill Portal Validation (`version: 1.0.0621`):{" "}
                        <span className={validation?.ok ? "text-emerald-700" : "text-amber-700"}>
                          {validation?.ok ? "ALL 6 CHECKS PASSED — READY FOR PORTAL UPLOAD" : "CHECK WARNINGS BELOW"}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowRawJson((v) => !v)}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      {showRawJson ? "Hide JSON Preview" : "Show JSON Preview"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyJson()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-bold text-[#4c3cce] hover:bg-indigo-100"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Copy JSON
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadJson}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-[#3f31b8]"
                    >
                      <Download className="h-4 w-4" />
                      Download EWAY_BILL.json
                    </button>
                  </div>
                </div>

                {validation && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-[11px]">
                    {validation.checks.map((c, idx) => (
                      <div
                        key={idx}
                        className={`rounded-lg border px-2.5 py-1.5 ${
                          c.ok
                            ? "border-emerald-200 bg-emerald-50/60 text-emerald-900"
                            : "border-amber-200 bg-amber-50/80 text-amber-900"
                        }`}
                      >
                        <div className="font-bold">
                          {c.ok ? "✓" : "⚠"} {c.label}
                        </div>
                        <div className="text-[10px] font-mono opacity-85 truncate">{c.detail}</div>
                      </div>
                    ))}
                  </div>
                )}

                {showRawJson && (
                  <pre className="max-h-72 overflow-auto rounded-xl bg-slate-900 p-3.5 text-[11px] font-mono text-emerald-300 leading-relaxed">
                    {jsonString}
                  </pre>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
