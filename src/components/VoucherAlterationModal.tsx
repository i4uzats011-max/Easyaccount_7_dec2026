"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Globe,
  Layers,
  Lock,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { downloadEwayBillPdf } from "@/lib/eway-pdf";
import { formatDateDdMmYy } from "@/lib/date-format";
import { InterCompanyMirrorModal, INTERCOMPANY_MIRROR_TYPES } from "./InterCompanyMirrorModal";
import { parseApiFieldErrors } from "@/lib/format-error";

interface VoucherHeader {
  id: string;
  entity_id: string;
  voucher_number: string;
  voucher_type: string;
  voucher_sub_type?: string;
  posting_date: string;
  effective_date?: string;
  supplier_invoice_no?: string;
  supplier_invoice_date?: string;
  party_name?: string;
  party_gstin?: string;
  place_of_supply?: string;
  gst_registration_type?: string;
  gst_return_section?: string;
  is_rcm?: boolean;
  is_eligible_for_itc?: boolean;
  taxable_amount: string;
  igst_amount?: string;
  cgst_amount?: string;
  sgst_amount?: string;
  cess_amount?: string;
  gst_amount: string;
  total_amount: string;
  narration?: string;
  status: string;
  eway_bill_no?: string;
  eway_date?: string;
  eway_valid_until?: string;
  eway_part_b_updated?: boolean;
  eway_qr_payload?: string;
  vehicle_no?: string;
  transporter_name?: string;
  transporter_id?: string;
  from_pincode?: string;
  to_pincode?: string;
  distance_km?: number | null;
  irn_no?: string;
  irn_ack_no?: string;
  irn_ack_date?: string;
  irn_signed_qr?: string;
  public_share_id?: string;
  audit_status?: string;
  audit_note?: string;
  is_import?: boolean;
  bill_of_entry_no?: string;
  bill_of_entry_date?: string;
  port_code?: string;
  assessable_value?: string;
  currency_code?: string;
  exchange_rate?: string;
  forex_amount?: string;
}

interface EditableInvLine {
  item_id?: string | null;
  accounting_ledger_id?: string | null;
  item_name: string;
  godown_name: string;
  destination_godown_name?: string;
  batch_name?: string;
  entry_direction?: "IN" | "OUT" | "PHYS" | "NONE";
  hsn_code: string;
  gst_rate: number;
  qty: number;
  billed_qty: number;
  unit_code: string;
  alt_qty: number;
  alt_unit_code: string;
  rate: number;
  rate_unit_code: string;
  discount_pct: number;
  taxable_amount: number;
  assessable_value: number;
  currency_code: string;
  exchange_rate: number;
  forex_amount: number;
}

interface EditableJournalLine {
  account_id: string;
  account_name: string;
  debit: number;
  credit: number;
  hsn_code?: string;
  gst_rate?: number;
  is_rcm?: boolean;
  description: string;
}

interface VoucherDetailPayload {
  voucher: VoucherHeader;
  journalLines: Array<{
    account_id: string;
    account_name?: string;
    debit: string;
    credit: string;
    hsn_code?: string;
    gst_rate?: string;
    is_rcm?: boolean;
    description: string;
    currency_code?: string;
    exchange_rate?: string;
    forex_amount?: string;
  }>;
  inventoryLines: Array<{
    item_id?: string | null;
    accounting_ledger_id?: string | null;
    item_name: string;
    godown_name: string;
    destination_godown_name?: string;
    batch_name?: string;
    entry_direction?: string;
    hsn_code?: string;
    gst_rate?: string;
    qty: string;
    billed_qty?: string;
    unit_code: string;
    alt_qty?: string;
    alt_unit_code?: string;
    rate: string;
    rate_unit_code?: string;
    discount_pct?: string;
    taxable_amount: string;
    assessable_value?: string;
    currency_code?: string;
    exchange_rate?: string;
    forex_amount?: string;
  }>;
  billAllocations?: Array<{ bill_name: string; bill_type: string; amount: string; dr_cr: string }>;
  bankAllocations?: Array<{ transaction_type: string; instrument_no: string; brs_status: string; amount: string; cpin?: string; cin?: string }>;
  attachments?: Array<{ id: string; file_name: string; web_view_link: string }>;
}

function fmt(n: number | string | undefined, dec = 2): string {
  const v = Number(n || 0);
  return v.toLocaleString("en-IN", { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function currSym(code?: string): string {
  const c = (code || "INR").toUpperCase();
  if (c === "USD") return "$";
  if (c === "EUR") return "€";
  if (c === "GBP") return "£";
  if (c === "JPY" || c === "CNY") return "¥";
  return c === "INR" ? "₹" : `${c} `;
}

export function VoucherAlterationModal({
  tenantId,
  voucherId,
  accountNamesById,
  initialMode = "view",
  onClose,
  onMutated,
  onOpenInStudio,
}: {
  tenantId: string;
  voucherId: string;
  accountNamesById?: Map<string, string>;
  initialMode?: "view" | "alter";
  onClose: () => void;
  onMutated?: (msg: string) => void;
  onOpenInStudio?: (voucherId: string) => void;
}) {
  const [modalMode, setModalMode] = useState<"view" | "alter">(initialMode);
  const isReadOnly = modalMode === "view";
  const [data, setData] = useState<VoucherDetailPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [errorFixHint, setErrorFixHint] = useState<string>("");
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  function errInputCls(keys: string | string[], base: string): string {
    const arr = Array.isArray(keys) ? keys : [keys];
    return arr.some((k) => Boolean(fieldErrors[k]))
      ? `${base} !border-rose-500 !bg-rose-50 ring-2 ring-rose-300`
      : base;
  }

  function clearFieldError(...keys: string[]) {
    setFieldErrors((prev) => {
      if (keys.every((k) => !prev[k])) return prev;
      const next = { ...prev };
      for (const k of keys) delete next[k];
      return next;
    });
  }

  function applyStructuredError(raw: unknown, fallback: string) {
    const parsed = parseApiFieldErrors(raw, fallback);
    setError(parsed.message);
    setFieldErrors(parsed.fields);
    setErrorFixHint(parsed.fixHint);
    const fl = parsed.fieldList;
    if (fl.some((f) => ["billOfEntryNo", "billOfEntryDate", "portCode", "exchangeRate", "currencyCode", "assessableValue"].includes(f))) {
      setExpandForexBoe(true);
    }
    if (fl.some((f) => ["placeOfSupply", "gstReturnSection", "isRcm", "isEligibleForItc"].includes(f))) {
      setExpandGstMeta(true);
    }
    if (fl.some((f) => ["ewayBillNo", "vehicleNo", "transporterId", "transporterName", "irnNo", "irnAckNo"].includes(f))) {
      setExpandEwayIrn(true);
    }
    if (fl.some((f) => f === "hsnCode" || f === "inventoryLines")) {
      setExpandStockItems(true);
    }
  }

  // Editable Header Fields
  const [partyName, setPartyName] = useState("");
  const [partySuggestions, setPartySuggestions] = useState<Array<{ id: string; name: string; gstin?: string; sub?: string; kind: "PARTY" | "LEDGER" }>>([]);
  const [partySuggestOpen, setPartySuggestOpen] = useState(false);
  const [itemSuggestRow, setItemSuggestRow] = useState<number | null>(null);
  const [itemSuggestions, setItemSuggestions] = useState<Array<{ id: string; name: string; hsn_code?: string; gst_rate?: string; unit?: string; qty?: number }>>([]);
  const [partyGstin, setPartyGstin] = useState("");
  const [placeOfSupply, setPlaceOfSupply] = useState("");
  const [gstReturnSection, setGstReturnSection] = useState("");
  const [isRcm, setIsRcm] = useState(false);
  const [isEligibleForItc, setIsEligibleForItc] = useState(true);
  const [postingDate, setPostingDate] = useState("");
  const [effectiveDate, setEffectiveDate] = useState("");
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState("");
  const [supplierInvoiceDate, setSupplierInvoiceDate] = useState("");
  const [narration, setNarration] = useState("");
  const [status, setStatus] = useState("POSTED");

  // Live typo-tolerant Party Name suggestions inside Voucher Alter/Create Modal
  useEffect(() => {
    if (!open || !partySuggestOpen || !tenantId) return;
    const q = partyName.trim();
    if (q.length < 1) {
      setPartySuggestions([]);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      const qs = new URLSearchParams({ tenantId, q, includeSiblings: "1" });
      if (data?.voucher?.entity_id) qs.set("activeEntityId", data.voucher.entity_id);
      fetch(`/api/accounting/fuzzy-search?${qs.toString()}`, { signal: ctrl.signal, cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (ctrl.signal.aborted || !j?.ok) return;
          const seen = new Set<string>();
          const merged: Array<{ id: string; name: string; gstin?: string; sub?: string; kind: "PARTY" | "LEDGER" }> = [];
          for (const p of (j.parties ?? []) as Array<{ id: string; name: string; gstin?: string; party_type?: string }>) {
            const k = p.name.trim().toLowerCase();
            if (!k || seen.has(k)) continue;
            seen.add(k);
            merged.push({ id: p.id, name: p.name, gstin: p.gstin, sub: p.party_type, kind: "PARTY" });
          }
          for (const l of (j.ledgers ?? []) as Array<{ id: string; name: string; sub_group?: string; account_group?: string }>) {
            const k = l.name.trim().toLowerCase();
            if (!k || seen.has(k)) continue;
            seen.add(k);
            merged.push({ id: l.id, name: l.name, sub: l.sub_group || l.account_group, kind: "LEDGER" });
          }
          setPartySuggestions(merged.slice(0, 10));
        })
        .catch(() => {});
    }, 180);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [open, partySuggestOpen, partyName, tenantId, data?.voucher?.entity_id]);
  const [auditStatus, setAuditStatus] = useState("NOT_VERIFIED");
  const [auditNote, setAuditNote] = useState("");
  const [ewayBillNo, setEwayBillNo] = useState("");
  const [ewayDate, setEwayDate] = useState("");
  const [ewayValidUntil, setEwayValidUntil] = useState("");
  const [ewayQrPayload, setEwayQrPayload] = useState("");
  const [vehicleNo, setVehicleNo] = useState("");
  const [transporterName, setTransporterName] = useState("");
  const [transporterId, setTransporterId] = useState("");
  const [irnNo, setIrnNo] = useState("");
  const [irnAckNo, setIrnAckNo] = useState("");
  const [irnAckDate, setIrnAckDate] = useState("");
  const [irnSignedQr, setIrnSignedQr] = useState("");
  const [publicShareId, setPublicShareId] = useState("");

  // Editable Dual-Currency & BOE Fields
  const [isImport, setIsImport] = useState(false);
  const [billOfEntryNo, setBillOfEntryNo] = useState("");
  const [billOfEntryDate, setBillOfEntryDate] = useState("");
  const [portCode, setPortCode] = useState("");
  const [currencyCode, setCurrencyCode] = useState("INR");
  const [exchangeRate, setExchangeRate] = useState(1);
  const [headerForexAmount, setHeaderForexAmount] = useState(0);
  const [fxLoading, setFxLoading] = useState(false);
  const [assessableValue, setAssessableValue] = useState(0);

  // Editable Lines
  const [invLines, setInvLines] = useState<EditableInvLine[]>([]);

  // Live typo-tolerant Item Name suggestions inside Voucher Alter Modal
  const activeItemQuery = itemSuggestRow !== null ? (invLines[itemSuggestRow]?.item_name || "").trim() : "";
  useEffect(() => {
    if (!open || itemSuggestRow === null || !tenantId || activeItemQuery.length < 1) {
      setItemSuggestions([]);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      const qs = new URLSearchParams({ tenantId, q: activeItemQuery, includeSiblings: "1" });
      if (data?.voucher?.entity_id) qs.set("activeEntityId", data.voucher.entity_id);
      fetch(`/api/accounting/fuzzy-search?${qs.toString()}`, { signal: ctrl.signal, cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (ctrl.signal.aborted || !j?.ok) return;
          setItemSuggestions(((j.items ?? []) as Array<{ id: string; name: string; hsn_code?: string; gst_rate?: string; unit?: string; qty?: number }>).slice(0, 10));
        })
        .catch(() => {});
    }, 180);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [open, itemSuggestRow, activeItemQuery, tenantId, data?.voucher?.entity_id]);
  const [jLines, setJLines] = useState<EditableJournalLine[]>([]);
  const [invDirty, setInvDirty] = useState(false);
  const [jlDirty, setJlDirty] = useState(false);
  // Collapsible optional sections — auto-opened ONLY when populated or relevant voucher type
  const [expandForexBoe, setExpandForexBoe] = useState(false);
  const [expandGstMeta, setExpandGstMeta] = useState(false);
  const [expandEwayIrn, setExpandEwayIrn] = useState(false);
  const [expandStockItems, setExpandStockItems] = useState(false);
  const [showAllOptional, setShowAllOptional] = useState(false);
  const [showIcMirrorModal, setShowIcMirrorModal] = useState(false);
  const [attUploadBusy, setAttUploadBusy] = useState(false);

  async function handleUploadMoreAttachments(fileList: FileList | null) {
    if (!fileList || fileList.length === 0 || !data?.voucher) return;
    setAttUploadBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.set("tenantId", tenantId);
      fd.set("entityId", data.voucher.entity_id);
      fd.set("voucherId", data.voucher.id);
      fd.set("provider", "VPS_SERVER");
      Array.from(fileList).forEach((f) => fd.append("files", f));
      const res = await fetch("/api/byos/attach", { method: "POST", body: fd });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String(j.error || `Upload failed (HTTP ${res.status})`));
      const added = Array.isArray(j.attachments)
        ? (j.attachments as Array<{ id: string; file_name: string; web_view_link: string }>)
        : [];
      setData((prev) => {
        if (!prev) return prev;
        const existingIds = new Set((prev.attachments ?? []).map((a) => a.id));
        const merged = [...(prev.attachments ?? []), ...added.filter((a) => !existingIds.has(a.id))];
        return { ...prev, attachments: merged };
      });
      const msg = `Attached ${added.length} document(s) to ${data.voucher.voucher_number} ✓`;
      setInfoMsg(msg);
      onMutated?.(msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to attach documents");
    } finally {
      setAttUploadBusy(false);
    }
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [busy, onClose]);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      if (cancelled) return;
      setLoading(true);
      setError(null);
      fetch(
        `/api/accounting/vouchers?tenantId=${encodeURIComponent(tenantId)}&voucherId=${encodeURIComponent(voucherId)}`,
        { cache: "no-store" }
      )
        .then((res) => (res.ok ? res.json().catch(() => null) : res.json().catch(() => ({}))))
        .then((json) => {
          if (cancelled) return;
          if (!json?.voucher) {
            setError(json?.error || "Voucher could not be loaded.");
            return;
          }
          const payload = json as VoucherDetailPayload;
          const v = payload.voucher;
          setData(payload);
          setPartyName(v.party_name || "");
          setPartyGstin(v.party_gstin || "");
          setPlaceOfSupply(v.place_of_supply || "");
          setGstReturnSection(v.gst_return_section || "");
          setIsRcm(Boolean(v.is_rcm));
          setIsEligibleForItc(v.is_eligible_for_itc !== false);
          setPostingDate(v.posting_date || "");
          setEffectiveDate(v.effective_date || v.posting_date || "");
          setSupplierInvoiceNo(v.supplier_invoice_no || "");
          setSupplierInvoiceDate(v.supplier_invoice_date || "");
          setNarration(v.narration || "");
          setStatus(v.status || "POSTED");
          setAuditStatus(v.audit_status || "NOT_VERIFIED");
          setAuditNote(v.audit_note || "");
          setEwayBillNo(v.eway_bill_no || "");
          setEwayDate(
            v.eway_date && /^\d{4}-\d{2}-\d{2}$/.test(v.eway_date.trim())
              ? formatDateDdMmYy(v.eway_date)
              : v.eway_date || ""
          );
          setEwayValidUntil(v.eway_valid_until || "");
          setEwayQrPayload(v.eway_qr_payload || "");
          setVehicleNo(v.vehicle_no || "");
          setTransporterName(v.transporter_name || "");
          setTransporterId(v.transporter_id || "");
          setIrnNo(v.irn_no || "");
          setIrnAckNo(v.irn_ack_no || "");
          setIrnAckDate(v.irn_ack_date || "");
          setIrnSignedQr(v.irn_signed_qr || "");
          setPublicShareId(v.public_share_id || "");

          const hdrCurr = (v.currency_code || "INR").toUpperCase();
          const hdrFx = Math.max(0.0001, Number(Number(v.exchange_rate || 1).toFixed(4)) || 1);
          setIsImport(Boolean(v.is_import || (v.voucher_type === "PURCHASE" && v.bill_of_entry_no)));
          setBillOfEntryNo(v.bill_of_entry_no || "");
          setBillOfEntryDate(v.bill_of_entry_date || "");
          setPortCode(v.port_code || "");
          setCurrencyCode(hdrCurr);
          setExchangeRate(hdrFx);
          setHeaderForexAmount(Math.abs(Number(v.forex_amount || 0)));
          setAssessableValue(Math.abs(Number(v.assessable_value || 0)));

          setInvLines(
            (payload.inventoryLines ?? []).map((il) => {
              const lc = (il.currency_code || hdrCurr || "INR").toUpperCase();
              const lfx = Number(il.exchange_rate || hdrFx || 1) || 1;
              const inrAmt = Math.abs(Number(il.taxable_amount || 0));
              const rawForex = Math.abs(Number(il.forex_amount || 0));
              const resolvedForex =
                rawForex > 0
                  ? rawForex
                  : lc !== "INR" && lfx > 0 && inrAmt > 0
                    ? Number((inrAmt / lfx).toFixed(4))
                    : 0;
              return {
                item_id: il.item_id ?? null,
                accounting_ledger_id: il.accounting_ledger_id ?? null,
                item_name: il.item_name || "",
                godown_name: il.godown_name || "Main Location",
                destination_godown_name: il.destination_godown_name || "",
                batch_name: il.batch_name || "Primary Batch",
                entry_direction:
                  il.entry_direction === "IN" ||
                  il.entry_direction === "PHYS" ||
                  il.entry_direction === "NONE"
                    ? il.entry_direction
                    : "OUT",
                hsn_code: il.hsn_code || "",
                gst_rate: Number(il.gst_rate || 0),
                qty: Number(il.qty || 0),
                billed_qty: Number(il.billed_qty || il.qty || 0),
                unit_code: (il.unit_code || "PCS").toUpperCase(),
                alt_qty: Number(il.alt_qty || 0),
                alt_unit_code: (il.alt_unit_code || "").toUpperCase(),
                rate: Number(il.rate || 0),
                rate_unit_code: (il.rate_unit_code || il.unit_code || "PCS").toUpperCase(),
                discount_pct: Number(il.discount_pct || 0),
                taxable_amount: inrAmt,
                assessable_value: Math.abs(Number(il.assessable_value || 0)),
                currency_code: lc,
                exchange_rate: lfx,
                forex_amount: resolvedForex,
              };
            })
          );

          setJLines(
            (payload.journalLines ?? []).map((jl) => ({
              account_id: jl.account_id,
              account_name:
                jl.account_name || accountNamesById?.get(jl.account_id) || jl.description || jl.account_id.slice(0, 8),
              debit: Number(jl.debit || 0),
              credit: Number(jl.credit || 0),
              hsn_code: jl.hsn_code || "",
              gst_rate: Number(jl.gst_rate || 0),
              is_rcm: Boolean(jl.is_rcm),
              description: jl.description || "",
            }))
          );
          setInvDirty(false);
          setJlDirty(false);
          const vt = (v.voucher_type || "").toUpperCase();
          const isTrade = ["SALES", "PURCHASE", "CREDIT_NOTE", "DEBIT_NOTE"].includes(vt);
          setExpandForexBoe(
            Boolean(
              v.is_import ||
                (v.currency_code && v.currency_code.toUpperCase() !== "INR") ||
                v.bill_of_entry_no ||
                v.port_code ||
                Number(v.assessable_value || 0) > 0
            )
          );
          setExpandGstMeta(
            Boolean(
              isTrade ||
                v.gst_return_section ||
                v.place_of_supply ||
                v.is_rcm ||
                Number(v.gst_amount || 0) > 0
            )
          );
          setExpandEwayIrn(
            Boolean(
              v.eway_bill_no ||
                v.vehicle_no ||
                v.transporter_id ||
                v.transporter_name ||
                v.irn_no ||
                v.irn_ack_no ||
                v.irn_signed_qr ||
                v.eway_qr_payload
            )
          );
          setExpandStockItems(
            Boolean((payload.inventoryLines ?? []).length > 0 || isTrade || vt === "STOCK_JOURNAL")
          );
          setShowAllOptional(false);
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : "Network error");
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [tenantId, voucherId, accountNamesById]);

  const isDualCurrency = useMemo(
    () =>
      currencyCode !== "INR" ||
      isImport ||
      Boolean(billOfEntryNo.trim()) ||
      invLines.some((l) => l.currency_code !== "INR" || l.forex_amount > 0),
    [currencyCode, isImport, billOfEntryNo, invLines]
  );

  const totalForexSum = useMemo(() => {
    const lineSum = invLines.reduce((s, l) => s + Math.abs(l.forex_amount || 0), 0);
    if (lineSum > 0) return Number(lineSum.toFixed(4));
    if (headerForexAmount > 0) return Number(headerForexAmount.toFixed(4));
    return Math.abs(Number(data?.voucher?.forex_amount || 0));
  }, [invLines, headerForexAmount, data?.voucher?.forex_amount]);

  async function fetchAlterAs11Rate(targetCurr: string) {
    if (!targetCurr || targetCurr === "INR") {
      setExchangeRate(1);
      setHeaderForexAmount(0);
      return;
    }
    setFxLoading(true);
    try {
      const qs = new URLSearchParams({
        from: targetCurr,
        to: "INR",
        date: postingDate || new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
        tenantId,
      });
      const res = await fetch(`/api/forex/as11-rate?${qs.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (res.ok && Number(json.rate) > 0) {
        const nextR = Number(Number(json.rate).toFixed(4));
        applyExchangeRateToAllLines(nextR);
        if (invLines.length === 0) {
          const baseInr = Math.abs(Number(data?.voucher?.total_amount || 0));
          if (headerForexAmount <= 0 && baseInr > 0) {
            setHeaderForexAmount(Number((baseInr / nextR).toFixed(2)));
          }
        }
        setInfoMsg(`AS-11 spot rate fetched: 1 ${targetCurr} = ₹${nextR.toFixed(4)}`);
      }
    } catch {
      // keep manual rate
    } finally {
      setFxLoading(false);
    }
  }

  const totalInvInrSum = useMemo(
    () => Number(invLines.reduce((s, l) => s + Math.abs(l.taxable_amount || 0), 0).toFixed(2)),
    [invLines]
  );
  const totalInvAssessSum = useMemo(
    () => Number(invLines.reduce((s, l) => s + Math.abs(l.assessable_value || 0), 0).toFixed(2)),
    [invLines]
  );
  const totalDr = useMemo(() => Number(jLines.reduce((s, l) => s + Number(l.debit || 0), 0).toFixed(2)), [jLines]);
  const totalCr = useMemo(() => Number(jLines.reduce((s, l) => s + Number(l.credit || 0), 0).toFixed(2)), [jLines]);
  const isBalanced = Math.abs(totalDr - totalCr) <= 0.05;

  function applyExchangeRateToAllLines(nextRate: number) {
    const safeRate = Math.max(0.0001, nextRate || 1);
    setExchangeRate(safeRate);
    if (currencyCode === "INR") return;
    setInvLines((prev) =>
      prev.map((l) => {
        const fx = l.forex_amount > 0 ? l.forex_amount : safeRate > 0 ? Number((l.taxable_amount / safeRate).toFixed(4)) : 0;
        const nextInr = Number((fx * safeRate).toFixed(2));
        const nextUnitRate = l.qty > 0 ? Number((nextInr / l.qty).toFixed(4)) : l.rate;
        return {
          ...l,
          currency_code: currencyCode,
          exchange_rate: safeRate,
          forex_amount: fx,
          taxable_amount: fx > 0 ? nextInr : l.taxable_amount,
          rate: fx > 0 ? nextUnitRate : l.rate,
        };
      })
    );
    setInvDirty(true);
    setInfoMsg(`Applied exchange rate ₹${safeRate.toFixed(4)}/${currencyCode} to ${invLines.length} item lines.`);
  }

  async function runAction(payload: Record<string, unknown>, msg: string, closeAfter = false) {
    setBusy(true);
    setError(null);
    setFieldErrors({});
    setErrorFixHint("");
    try {
      const res = await fetch("/api/accounting/display-reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, voucherId, ...payload }),
      });
      const raw = await res.text();
      let json: Record<string, unknown> = {};
      try {
        json = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        json = {};
      }
      if (!res.ok) {
        applyStructuredError(json, `Update failed (${res.status})`);
        return;
      }
      onMutated?.(`Successful: ${msg}`);
      if (closeAfter) onClose();
    } catch (err) {
      applyStructuredError(err, "Action failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveFullAlteration(allowDuplicateBillDiffDate = false) {
    if (!data?.voucher) return;
    if (jlDirty && jLines.length < 2) {
      applyStructuredError(
        { error: "A double-entry voucher requires at least 2 accounting ledger lines.", field: "lines" },
        "Insufficient ledger lines"
      );
      return;
    }
    if (jlDirty && !isBalanced) {
      applyStructuredError(
        { error: `Cannot save unbalanced journal: Debit ₹${fmt(totalDr)} vs Credit ₹${fmt(totalCr)}. Balance lines first.`, field: "lines" },
        "Unbalanced journal"
      );
      return;
    }
    setBusy(true);
    setError(null);
    setFieldErrors({});
    setErrorFixHint("");
    setInfoMsg(null);
    try {
      const effectiveAssess = totalInvAssessSum > 0 ? totalInvAssessSum : assessableValue;
      const cleanVehicle = vehicleNo.trim().toUpperCase();
      const prevVehicle = String(data.voucher.vehicle_no || "").trim().toUpperCase();
      const ewayPartBFlag =
        cleanVehicle.length > 0 && (cleanVehicle !== prevVehicle || Boolean(data.voucher.eway_part_b_updated))
          ? true
          : Boolean(data.voucher.eway_part_b_updated);
      const patchPayload: Record<string, unknown> = {
        tenantId,
        voucherId,
        postingDate: postingDate || undefined,
        effectiveDate: effectiveDate || undefined,
        supplierInvoiceNo,
        supplierInvoiceDate,
        partyName,
        partyGstin,
        narration,
        status,
        ewayBillNo,
        ewayDate,
        ewayValidUntil,
        ewayPartBUpdated: ewayPartBFlag,
        ewayQrPayload,
        vehicleNo: cleanVehicle,
        transporterName,
        transporterId,
        irnNo,
        irnAckNo,
        irnAckDate,
        irnSignedQr,
        placeOfSupply,
        gstReturnSection,
        isRcm,
        isEligibleForItc,
        isImport,
        billOfEntryNo,
        billOfEntryDate,
        portCode,
        currencyCode,
        exchangeRate,
        forexAmount: totalForexSum,
        assessableValue: effectiveAssess,
        ...(allowDuplicateBillDiffDate ? { allowDuplicateBillDiffDate: true } : {}),
      };
      if (invDirty) {
        patchPayload.taxableAmount = totalInvInrSum;
        patchPayload.inventoryLines = invLines.map((l) => ({
          itemId: l.item_id ?? null,
          accountingLedgerId: l.accounting_ledger_id ?? null,
          itemName: l.item_name.trim() || "Stock Item",
          godownName: l.godown_name || "Main Location",
          destinationGodownName: l.destination_godown_name || "",
          batchName: l.batch_name || "Primary Batch",
          entryDirection: l.entry_direction || "OUT",
          hsnCode: l.hsn_code || "",
          gstRate: Number(l.gst_rate || 0),
          qty: Number(l.qty || 0),
          billedQty: Number(l.billed_qty || l.qty || 0),
          unitCode: (l.unit_code || "PCS").toUpperCase(),
          altQty: Number(l.alt_qty || 0),
          altUnitCode: (l.alt_unit_code || "").toUpperCase(),
          rate: Number(l.rate || 0),
          rateUnitCode: (l.rate_unit_code || l.unit_code || "PCS").toUpperCase(),
          discountPct: Number(l.discount_pct || 0),
          taxableAmount: Number(l.taxable_amount || 0),
          assessableValue: Number(l.assessable_value || 0),
          currencyCode: (l.currency_code || currencyCode || "INR").toUpperCase(),
          exchangeRate: Number(l.exchange_rate || exchangeRate || 1),
          forexAmount: Number(l.forex_amount || 0),
        }));
      }
      if (jlDirty && jLines.length >= 2) {
        patchPayload.lines = jLines.map((jl) => ({
          accountId: jl.account_id,
          debit: Number(jl.debit || 0),
          credit: Number(jl.credit || 0),
          hsnCode: jl.hsn_code || "",
          gstRate: Number(jl.gst_rate || 0),
          isRcm: Boolean(jl.is_rcm),
          currencyCode,
          exchangeRate,
          forexAmount:
            currencyCode !== "INR" && exchangeRate > 0
              ? Number((Math.max(Number(jl.debit || 0), Number(jl.credit || 0)) / exchangeRate).toFixed(4))
              : 0,
          description: jl.description || "",
        }));
        // Recompute GST header totals from edited journal lines so register/GST reports never drift
        let igstDr = 0;
        let igstCr = 0;
        let cgstDr = 0;
        let cgstCr = 0;
        let sgstDr = 0;
        let sgstCr = 0;
        let cessDr = 0;
        let cessCr = 0;
        let roundOffNet = 0;
        let sawTaxLine = false;
        for (const jl of jLines) {
          const nm = `${jl.account_name || ""} ${jl.description || ""}`;
          const dr = Math.max(0, Number(jl.debit || 0));
          const cr = Math.max(0, Number(jl.credit || 0));
          if (/\bround(?:ing)?\s*[-_]?\s*off\b/i.test(nm)) {
            roundOffNet += Math.abs(dr - cr);
            continue;
          }
          if (/\b(?:tds|tcs|bcd|sws|caidc|duty\s*payable|custom\s*duty)\b/i.test(nm)) continue;
          if (/\b(?:i\s*gst|integrated\s*gst)\b|\bi\s*gst(?:\d|%)/i.test(nm)) {
            igstDr += dr;
            igstCr += cr;
            sawTaxLine = true;
          } else if (/\b(?:c\s*gst|central\s*gst)\b|\bc\s*gst(?:\d|%)/i.test(nm)) {
            cgstDr += dr;
            cgstCr += cr;
            sawTaxLine = true;
          } else if (/\b(?:s\s*gst|ut\s*gst|u\s*tgst|state\s*gst)\b|\b(?:s\s*gst|ut\s*gst)(?:\d|%)/i.test(nm)) {
            sgstDr += dr;
            sgstCr += cr;
            sawTaxLine = true;
          } else if (/\bcess\b/i.test(nm)) {
            cessDr += dr;
            cessCr += cr;
            sawTaxLine = true;
          }
        }
        if (sawTaxLine || Number(data.voucher.gst_amount || 0) > 0) {
          const nextIgst = Number(Math.abs(igstDr - igstCr).toFixed(2));
          const nextCgst = Number(Math.abs(cgstDr - cgstCr).toFixed(2));
          const nextSgst = Number(Math.abs(sgstDr - sgstCr).toFixed(2));
          const nextCess = Number(Math.abs(cessDr - cessCr).toFixed(2));
          const nextGstTotal = Number((nextIgst + nextCgst + nextSgst + nextCess).toFixed(2));
          patchPayload.igstAmount = nextIgst;
          patchPayload.cgstAmount = nextCgst;
          patchPayload.sgstAmount = nextSgst;
          patchPayload.cessAmount = nextCess;
          patchPayload.gstAmount = nextGstTotal;
          if (!invDirty && invLines.length === 0) {
            patchPayload.taxableAmount = Math.max(
              0,
              Number((Math.max(totalDr, totalCr) - nextGstTotal - roundOffNet).toFixed(2))
            );
          }
        }
      }

      const patchRes = await fetch("/api/accounting/vouchers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patchPayload),
      });
      const patchRaw = await patchRes.text();
      let patchJson: Record<string, unknown> = {};
      try {
        patchJson = patchRaw ? (JSON.parse(patchRaw) as Record<string, unknown>) : {};
      } catch {
        patchJson = {};
      }
      if (
        patchRes.status === 409 &&
        String(patchJson.code || "").startsWith("DUPLICATE_") &&
        patchJson.allowOverride === true &&
        !allowDuplicateBillDiffDate
      ) {
        const proceed = window.confirm(
          `${String(patchJson.error || "Already entered!")}\n\nClick OK / Yes to save this alteration anyway, or Cancel to review.`
        );
        if (proceed) {
          setBusy(false);
          await handleSaveFullAlteration(true);
          return;
        }
        applyStructuredError(patchJson, "Save cancelled due to duplicate Party Invoice No.");
        return;
      }
      if (!patchRes.ok) {
        applyStructuredError(patchJson, `Voucher alteration save failed (${patchRes.status}).`);
        return;
      }

      // PATCH /api/accounting/vouchers already persisted status, effectiveDate, ewayBillNo, ewayPartBUpdated, vehicleNo, transporterId atomically.
      // Only call display-reports when audit verification metadata changed.
      const auditChanged =
        auditStatus !== (data.voucher.audit_status || "NOT_VERIFIED") ||
        auditNote !== (data.voucher.audit_note || "");
      if (auditChanged) {
        const auditNoteRes = await fetch("/api/accounting/display-reports", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "update_voucher_audit",
            tenantId,
            voucherIds: [voucherId],
            auditStatus,
            auditNote,
          }),
        });
        if (!auditNoteRes.ok) {
          const anj = await auditNoteRes.json().catch(() => ({}));
          throw new Error(anj.error || "Voucher saved, but failed updating audit verification note.");
        }
      }

      setInvDirty(false);
      setJlDirty(false);
      onMutated?.("Successful: Full voucher alteration saved (header, dual-currency, items & ledgers).");
      onClose();
    } catch (err) {
      applyStructuredError(err, "Failed saving alteration.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!window.confirm("Delete this voucher permanently?")) return;
    setBusy(true);
    setError(null);
    setFieldErrors({});
    setErrorFixHint("");
    try {
      const res = await fetch(
        `/api/accounting/vouchers?tenantId=${encodeURIComponent(tenantId)}&voucherId=${encodeURIComponent(voucherId)}`,
        { method: "DELETE" }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        applyStructuredError(json, "Delete failed");
        return;
      }
      onMutated?.("Successful: Voucher deleted.");
      onClose();
    } catch (err) {
      applyStructuredError(err, "Delete failed");
    } finally {
      setBusy(false);
    }
  }

  const v = data?.voucher;
  const sym = currSym(currencyCode);

  return (
    <div
      className="fixed inset-0 z-[80] bg-slate-950/65 flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-6xl max-h-[92vh] bg-white rounded-2xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden text-xs">
        <div className="px-5 py-3 bg-[#1c1f2e] text-white flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="rounded bg-[#4c3cce] px-2 py-0.5 text-[11px] font-bold uppercase shrink-0">
              {v?.voucher_type || "VOUCHER"}
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-bold truncate">
                Voucher Inspection &amp; Alteration — {v?.voucher_number || voucherId.slice(0, 8)}
              </h3>
              <div className="text-[11px] text-slate-300 font-mono truncate">
                {formatDateDdMmYy(postingDate || v?.posting_date || "")} {partyName ? `• ${partyName}` : ""}{" "}
                {partyGstin ? `• ${partyGstin}` : ""}
                {isDualCurrency && currencyCode !== "INR" ? ` • ${currencyCode} @ ₹${exchangeRate.toFixed(4)}` : ""}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {onOpenInStudio && v && (
              <button
                type="button"
                onClick={() => onOpenInStudio(v.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/50 bg-indigo-500/20 hover:bg-indigo-500/35 px-2.5 py-1 text-[11px] font-semibold text-indigo-100"
              >
                <ExternalLink className="h-3 w-3" /> Open Full Studio
              </button>
            )}
            <div className="inline-flex rounded-lg border border-slate-600 bg-slate-900/70 p-0.5 text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setModalMode("view")}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                  isReadOnly ? "bg-sky-500 text-slate-950" : "text-slate-300 hover:text-white"
                }`}
              >
                <Eye className="h-3 w-3" /> Read-Only
              </button>
              <button
                type="button"
                onClick={() => {
                  const vt = String(v?.voucher_type || "").toUpperCase();
                  if (
                    onOpenInStudio &&
                    v &&
                    ["SALES", "PURCHASE", "EXPENSE", "CREDIT_NOTE", "DEBIT_NOTE", "JOURNAL", "MANUFACTURING"].includes(vt)
                  ) {
                    onClose();
                    onOpenInStudio(v.id);
                    return;
                  }
                  setModalMode("alter");
                }}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                  !isReadOnly ? "bg-amber-400 text-slate-950" : "text-slate-300 hover:text-white"
                }`}
              >
                <Pencil className="h-3 w-3" /> Alter Mode
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close voucher modal"
              title="Close (Esc)"
              className="text-slate-300 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {loading && (
          <div className="p-10 text-center text-slate-500 flex items-center justify-center gap-2">
            <RefreshCw className="h-4 w-4 animate-spin" /> Loading voucher details...
          </div>
        )}

        {error && (
          <div className="mx-5 mt-3 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-rose-800 space-y-1">
            <div className="font-bold text-[11px]">Unsuccessful — Reason &amp; Affected Field(s)</div>
            <div className="font-medium text-[11px]">{error}</div>
            {Object.keys(fieldErrors).length > 0 && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {Object.keys(fieldErrors).map((f) => (
                  <span key={f} className="rounded bg-rose-200/80 border border-rose-300 px-1.5 py-0.5 font-mono text-[10px] font-bold text-rose-950">
                    Field: {f}
                  </span>
                ))}
              </div>
            )}
            {errorFixHint && (
              <div className="text-[10.5px] font-semibold text-rose-900">Fix: {errorFixHint}</div>
            )}
          </div>
        )}
        {infoMsg && (
          <div className="mx-5 mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-800 font-medium">
            {infoMsg}
          </div>
        )}

        {!loading && v && (
          <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
            {/* Summary KPI Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                <div className="text-[10px] text-slate-500 font-semibold uppercase">Party / Ref</div>
                <div className="font-bold text-slate-900 truncate">{partyName || "—"}</div>
                <div className="text-[10px] font-mono text-slate-500 truncate">
                  {supplierInvoiceNo ? `Inv: ${supplierInvoiceNo}` : v.place_of_supply || "—"}
                </div>
              </div>
              <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 p-2.5">
                <div className="text-[10px] text-[#4c3cce] font-semibold uppercase">Taxable / Assessable</div>
                <div className="font-bold font-mono text-slate-900">₹{fmt(invDirty ? totalInvInrSum : v.taxable_amount)}</div>
                <div className="text-[10px] font-mono text-indigo-800">
                  Assess: ₹{fmt(totalInvAssessSum > 0 ? totalInvAssessSum : assessableValue)}
                </div>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-2.5">
                <div className="text-[10px] text-amber-800 font-semibold uppercase">Dual Currency (FX)</div>
                <div className="font-bold font-mono text-amber-950">
                  {currencyCode !== "INR" ? `${sym}${fmt(totalForexSum, 2)} ${currencyCode}` : "INR Domestic"}
                </div>
                <div className="text-[10px] font-mono text-amber-800">
                  {currencyCode !== "INR" ? `@ ₹${exchangeRate.toFixed(4)} / ${currencyCode}` : "Rate: 1.0000"}
                </div>
              </div>
              <div className="rounded-lg border border-sky-200 bg-sky-50/50 p-2.5">
                <div className="text-[10px] text-sky-800 font-semibold uppercase">GST Split</div>
                <div className="font-bold font-mono text-sky-950">₹{fmt(v.gst_amount)}</div>
                <div className="text-[10px] font-mono text-sky-800">
                  IGST {fmt(v.igst_amount)} • C {fmt(v.cgst_amount)} • S {fmt(v.sgst_amount)}
                </div>
              </div>
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-2.5">
                <div className="text-[10px] text-emerald-700 font-semibold uppercase">Total Voucher Value</div>
                <div className="text-sm font-extrabold font-mono text-emerald-900">
                  ₹{fmt(jlDirty ? totalDr : v.total_amount)}
                </div>
                <div className="text-[10px] font-semibold text-emerald-700">
                  {status} • {auditStatus}
                </div>
              </div>
            </div>

            {/* Prominent E-Way Bill & E-Invoice Status Badges (visible immediately in Alter & View Mode) */}
            {(ewayBillNo || irnNo) && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-[11px]">
                {ewayBillNo && (
                  <div className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-amber-950 font-mono">
                    <span className="font-sans font-bold uppercase text-[9.5px] text-amber-800">E-Way Bill:</span>
                    <strong>{ewayBillNo}</strong>
                    {ewayValidUntil && <span className="text-[10px] text-amber-800">• Valid: {ewayValidUntil}</span>}
                    {vehicleNo && <span className="text-[10px] text-slate-700">• {vehicleNo}</span>}
                    <button
                      type="button"
                      onClick={() => void navigator.clipboard?.writeText(ewayBillNo)}
                      className="rounded border border-amber-300 bg-white px-1.5 py-0.5 font-sans text-[9.5px] font-bold text-amber-900 hover:bg-amber-100"
                    >
                      Copy
                    </button>
                  </div>
                )}
                {irnNo && (
                  <div className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-emerald-950 font-mono max-w-full">
                    <span className="font-sans font-bold uppercase text-[9.5px] text-emerald-700">e-Invoice IRN:</span>
                    <strong className="truncate max-w-[260px]" title={irnNo}>{irnNo}</strong>
                    {irnAckNo && <span className="text-[10px] text-slate-600">• Ack: {irnAckNo}</span>}
                    {irnAckDate && <span className="text-[10px] text-slate-500">({irnAckDate})</span>}
                    <button
                      type="button"
                      onClick={() => void navigator.clipboard?.writeText(irnNo)}
                      className="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 font-sans text-[9.5px] font-bold text-emerald-800 hover:bg-emerald-100"
                    >
                      Copy
                    </button>
                  </div>
                )}
              </div>
            )}

            {isReadOnly && (
              <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-[11px] text-sky-900 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  <Lock className="h-3.5 w-3.5 text-sky-700" />
                  Read-Only View — Click Alter Mode to edit party, dual-currency FX rate, BOE, items, or ledgers.
                </span>
                <button
                  type="button"
                  onClick={() => setModalMode("alter")}
                  className="rounded bg-amber-500 px-2.5 py-0.5 text-[10px] font-bold text-slate-950 hover:bg-amber-400"
                >
                  Switch to Alter Mode
                </button>
              </div>
            )}

            {/* Optional Section Toggles (Clean Tally-Style Progressive Disclosure — unfilled optional boxes stay hidden until opened) */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-[10.5px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-slate-500 mr-1">Optional Sections:</span>
                <button
                  type="button"
                  onClick={() => setExpandForexBoe((s) => !s)}
                  className={`rounded-full border px-2.5 py-0.5 font-semibold transition ${
                    expandForexBoe || showAllOptional || isDualCurrency
                      ? "bg-amber-100 border-amber-400 text-amber-950"
                      : "bg-white border-slate-300 text-slate-700 hover:bg-amber-50"
                  }`}
                >
                  {expandForexBoe || showAllOptional ? "−" : "+"} Import / BOE &amp; Forex
                </button>
                <button
                  type="button"
                  onClick={() => setExpandGstMeta((s) => !s)}
                  className={`rounded-full border px-2.5 py-0.5 font-semibold transition ${
                    expandGstMeta || showAllOptional
                      ? "bg-indigo-100 border-indigo-400 text-indigo-950"
                      : "bg-white border-slate-300 text-slate-700 hover:bg-indigo-50"
                  }`}
                >
                  {expandGstMeta || showAllOptional ? "−" : "+"} GST / Bill Ref / RCM
                </button>
                <button
                  type="button"
                  onClick={() => setExpandEwayIrn((s) => !s)}
                  className={`rounded-full border px-2.5 py-0.5 font-semibold transition ${
                    expandEwayIrn || showAllOptional
                      ? "bg-sky-100 border-sky-400 text-sky-950"
                      : "bg-white border-slate-300 text-slate-700 hover:bg-sky-50"
                  }`}
                >
                  {expandEwayIrn || showAllOptional ? "−" : "+"} E-Way / Vehicle / IRN
                </button>
                <button
                  type="button"
                  onClick={() => setExpandStockItems((s) => !s)}
                  className={`rounded-full border px-2.5 py-0.5 font-semibold transition ${
                    expandStockItems || showAllOptional
                      ? "bg-emerald-100 border-emerald-400 text-emerald-950"
                      : "bg-white border-slate-300 text-slate-700 hover:bg-emerald-50"
                  }`}
                >
                  {expandStockItems || showAllOptional ? "−" : "+"} Stock Items ({invLines.length})
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  const next = !showAllOptional;
                  setShowAllOptional(next);
                  setExpandForexBoe(next || isDualCurrency);
                  setExpandGstMeta(next || Boolean(gstReturnSection || placeOfSupply || isRcm));
                  setExpandEwayIrn(next || Boolean(ewayBillNo || vehicleNo || irnNo));
                  setExpandStockItems(next || invLines.length > 0);
                }}
                className="font-bold text-[#4c3cce] hover:underline whitespace-nowrap"
              >
                {showAllOptional ? "Hide Empty Fields" : "Show All Fields"}
              </button>
            </div>

            {/* Import BOE & Dual-Currency Control Panel (Hidden unless populated or toggled on) */}
            {(isDualCurrency || expandForexBoe || showAllOptional) && (
              <fieldset
                disabled={isReadOnly}
                className={`rounded-xl border p-3 space-y-2 ${
                  isReadOnly ? "border-amber-200 bg-amber-50/40" : "border-amber-300 bg-amber-50/60"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-bold text-amber-950">
                    <Globe className="h-3.5 w-3.5 text-amber-700" />
                    <span>Import Purchase / Bill of Entry &amp; Dual-Currency Control</span>
                    <label className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-700 ml-2">
                      <input
                        type="checkbox"
                        checked={isImport}
                        onChange={(e) => setIsImport(e.target.checked)}
                      />
                      Import Purchase (BOE)
                    </label>
                  </div>
                  {!isReadOnly && currencyCode !== "INR" && (
                    <button
                      type="button"
                      onClick={() => applyExchangeRateToAllLines(exchangeRate)}
                      className="rounded bg-amber-600 hover:bg-amber-700 text-white px-2.5 py-1 text-[10px] font-bold"
                    >
                      Recalc INR from {currencyCode} × {exchangeRate.toFixed(4)}
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-600">Currency</span>
                    <select
                      value={currencyCode}
                      onChange={(e) => {
                        const c = e.target.value;
                        setCurrencyCode(c);
                        setInvDirty(true);
                      }}
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                    >
                      <option value="INR">INR (₹)</option>
                      <option value="USD">USD ($)</option>
                      <option value="EUR">EUR (€)</option>
                      <option value="GBP">GBP (£)</option>
                      <option value="AED">AED</option>
                      <option value="CNY">CNY (¥)</option>
                      <option value="SGD">SGD</option>
                      <option value="JPY">JPY (¥)</option>
                    </select>
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-600">Exch. Rate (₹/{currencyCode})</span>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        step="0.0001"
                        value={exchangeRate}
                        onChange={(e) => {
                          setExchangeRate(Number(e.target.value) || 1);
                          clearFieldError("exchangeRate");
                        }}
                        className={errInputCls("exchangeRate", "w-full min-w-0 rounded border border-slate-300 bg-white px-2 py-1 font-mono font-bold text-amber-950")}
                      />
                      {currencyCode !== "INR" && (
                        <button
                          type="button"
                          disabled={fxLoading}
                          onClick={() => void fetchAlterAs11Rate(currencyCode)}
                          className="shrink-0 rounded border border-amber-400 bg-amber-100 hover:bg-amber-200 px-1.5 py-1 text-[9.5px] font-bold text-amber-950 disabled:opacity-50"
                          title="Fetch AS-11 spot rate"
                        >
                          {fxLoading ? "..." : "AS-11"}
                        </button>
                      )}
                    </div>
                  </label>
                  {currencyCode !== "INR" && invLines.length === 0 && (
                    <label className="space-y-0.5">
                      <span className="text-[10px] font-semibold text-amber-900">Forex Amt ({currencyCode})</span>
                      <input
                        type="number"
                        step="0.01"
                        value={headerForexAmount}
                        onChange={(e) => {
                          setHeaderForexAmount(Number(e.target.value) || 0);
                          setJlDirty(true);
                        }}
                        className="w-full rounded border border-amber-400 bg-white px-2 py-1 font-mono font-bold text-amber-950"
                      />
                    </label>
                  )}
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-600">Bill of Entry No</span>
                    <input
                      value={billOfEntryNo}
                      onChange={(e) => {
                        setBillOfEntryNo(e.target.value);
                        clearFieldError("billOfEntryNo");
                      }}
                      placeholder="BOE No"
                      className={errInputCls("billOfEntryNo", "w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono")}
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-600">BOE Date</span>
                    <input
                      type="date"
                      value={billOfEntryDate}
                      onChange={(e) => {
                        setBillOfEntryDate(e.target.value);
                        clearFieldError("billOfEntryDate");
                      }}
                      className={errInputCls("billOfEntryDate", "w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono")}
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-600">Port Code</span>
                    <input
                      value={portCode}
                      onChange={(e) => {
                        setPortCode(e.target.value.toUpperCase());
                        clearFieldError("portCode");
                      }}
                      placeholder="e.g. INCML6"
                      className={errInputCls("portCode", "w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono uppercase")}
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-600">Header Assessable (₹)</span>
                    <input
                      type="number"
                      step="0.01"
                      value={assessableValue}
                      onChange={(e) => setAssessableValue(Number(e.target.value) || 0)}
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                    />
                  </label>
                </div>
              </fieldset>
            )}

            {/* Header & Status Alteration Controls */}
            <fieldset
              disabled={isReadOnly}
              className={`rounded-xl border p-3 grid grid-cols-1 sm:grid-cols-4 gap-2.5 ${
                isReadOnly ? "border-slate-200 bg-slate-50/80 opacity-90" : "border-indigo-200 bg-indigo-50/40"
              }`}
            >
              <label className="sm:col-span-2 space-y-0.5 relative">
                <span className="text-[10px] font-semibold text-slate-700">Party Name <span className="text-[9px] font-normal text-indigo-600">(typo-tolerant suggestions)</span></span>
                <input
                  value={partyName}
                  onFocus={() => setPartySuggestOpen(true)}
                  onBlur={() => setTimeout(() => setPartySuggestOpen(false), 180)}
                  onChange={(e) => { setPartyName(e.target.value); setPartySuggestOpen(true); clearFieldError("partyName"); }}
                  className={errInputCls("partyName", "w-full rounded border border-slate-300 bg-white px-2 py-1 font-semibold")}
                />
                {!isReadOnly && partySuggestOpen && partySuggestions.length > 0 && (
                  <div className="absolute left-0 right-0 top-full z-50 mt-0.5 rounded-lg border border-indigo-200 bg-white shadow-xl max-h-52 overflow-y-auto divide-y divide-slate-100">
                    {partySuggestions.map((s) => (
                      <button
                        key={`${s.kind}-${s.id}`}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setPartyName(s.name);
                          if (s.gstin && /^[0-9A-Z]{15}$/i.test(s.gstin)) setPartyGstin(s.gstin.toUpperCase());
                          clearFieldError("partyName");
                          setPartySuggestOpen(false);
                        }}
                        className="w-full px-2.5 py-1.5 text-left hover:bg-indigo-50 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <span className="font-semibold text-slate-900 truncate">{s.name}</span>
                        <span className="shrink-0 text-[9.5px] font-mono text-slate-500">
                          {s.gstin ? s.gstin : s.sub || s.kind}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </label>
              <label className="space-y-0.5">
                <span className="text-[10px] font-semibold text-slate-700">Party GSTIN</span>
                <input value={partyGstin} onChange={(e) => { setPartyGstin(e.target.value.toUpperCase()); clearFieldError("partyGstin"); }} className={errInputCls("partyGstin", "w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono uppercase")} />
              </label>
              <label className="space-y-0.5">
                <span className="text-[10px] font-semibold text-slate-700">Posting Date</span>
                <input type="date" value={postingDate} onChange={(e) => { setPostingDate(e.target.value); clearFieldError("postingDate"); }} className={errInputCls("postingDate", "w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono")} />
              </label>
              <label className="space-y-0.5">
                <span className="text-[10px] font-semibold text-slate-700">Invoice / Bill Ref No</span>
                <input value={supplierInvoiceNo} onChange={(e) => { setSupplierInvoiceNo(e.target.value); clearFieldError("supplierInvoiceNo"); }} placeholder="Optional ref no." className={errInputCls("supplierInvoiceNo", "w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono")} />
              </label>
              <label className="space-y-0.5">
                <span className="text-[10px] font-semibold text-slate-700">Ref / Inv Date</span>
                <input type="date" value={supplierInvoiceDate} onChange={(e) => { setSupplierInvoiceDate(e.target.value); clearFieldError("supplierInvoiceDate"); }} className={errInputCls("supplierInvoiceDate", "w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono")} />
              </label>
              <label className="space-y-0.5">
                <span className="text-[10px] font-semibold text-slate-700">Effective Date</span>
                <input type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
              </label>
              <label className="space-y-0.5">
                <span className="text-[10px] font-semibold text-slate-700">Voucher Status</span>
                <select value={status} onChange={(e) => setStatus(e.target.value)} className="w-full rounded border border-slate-300 bg-white px-2 py-1">
                  <option value="POSTED">POSTED</option>
                  <option value="OPTIONAL">OPTIONAL</option>
                  <option value="DRAFT">DRAFT</option>
                  <option value="CANCELLED">CANCELLED</option>
                </select>
              </label>
              {(expandGstMeta || showAllOptional || gstReturnSection || placeOfSupply || isRcm) && (
                <>
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-indigo-800">GST Return Section</span>
                    <select value={gstReturnSection} onChange={(e) => setGstReturnSection(e.target.value)} className="w-full rounded border border-indigo-300 bg-white px-2 py-1 font-mono">
                      <option value="">Auto-Derive</option>
                      <option value="B2B">B2B</option>
                      <option value="B2B_RCM">B2B_RCM</option>
                      <option value="B2CL">B2CL</option>
                      <option value="B2CS">B2CS</option>
                      <option value="IMPG">IMPG (Import)</option>
                      <option value="EXPWP">EXPWP (Export w/ Tax)</option>
                      <option value="EXPWOP">EXPWOP (Export LUT)</option>
                      <option value="SEZWP">SEZWP</option>
                      <option value="SEZWOP">SEZWOP</option>
                      <option value="CDNR">CDNR</option>
                      <option value="CDNUR">CDNUR</option>
                      <option value="CDNR_RCM">CDNR_RCM</option>
                      <option value="NIL">NIL / Exempt</option>
                      <option value="EXCLUDED">EXCLUDED</option>
                    </select>
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-indigo-800">Place of Supply</span>
                    <input value={placeOfSupply} onChange={(e) => { setPlaceOfSupply(e.target.value); clearFieldError("placeOfSupply"); }} placeholder="e.g. 07-Delhi" className={errInputCls("placeOfSupply", "w-full rounded border border-indigo-300 bg-white px-2 py-1")} />
                  </label>
                  <div className="sm:col-span-2 flex items-center gap-4 pt-3 text-[11px] font-semibold text-slate-800">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input type="checkbox" checked={isRcm} onChange={(e) => setIsRcm(e.target.checked)} className="accent-[#4c3cce]" />
                      Reverse Charge (RCM)
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input type="checkbox" checked={isEligibleForItc} onChange={(e) => setIsEligibleForItc(e.target.checked)} className="accent-[#4c3cce]" />
                      ITC Eligible
                    </label>
                  </div>
                </>
              )}
              {(expandEwayIrn || showAllOptional || ewayBillNo || vehicleNo || transporterId || irnNo) && (
                <>
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-700">e-Way Bill No</span>
                    <input value={ewayBillNo} onChange={(e) => { setEwayBillNo(e.target.value); clearFieldError("ewayBillNo"); }} placeholder="12-digit EWB" className={errInputCls("ewayBillNo", "w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono")} />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-700">Vehicle No (Part B)</span>
                    <input value={vehicleNo} onChange={(e) => { setVehicleNo(e.target.value); clearFieldError("vehicleNo"); }} placeholder="DL01AB1234" className={errInputCls("vehicleNo", "w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono")} />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-700">Transporter ID</span>
                    <input value={transporterId} onChange={(e) => { setTransporterId(e.target.value); clearFieldError("transporterId"); }} placeholder="GSTIN of transporter" className={errInputCls("transporterId", "w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono")} />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-700">Transporter Name</span>
                    <input value={transporterName} onChange={(e) => setTransporterName(e.target.value)} placeholder="Transporter name" className="w-full rounded border border-slate-300 bg-white px-2 py-1" />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-700">EWB Date</span>
                    <input value={ewayDate} onChange={(e) => setEwayDate(e.target.value)} placeholder="DD/MM/YYYY HH:MM" className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-700">EWB Valid Until</span>
                    <input value={ewayValidUntil} onChange={(e) => setEwayValidUntil(e.target.value)} placeholder="DD/MM/YYYY" className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                  </label>
                  <label className="sm:col-span-2 space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-700">e-Invoice IRN (64-char)</span>
                    <input value={irnNo} onChange={(e) => setIrnNo(e.target.value)} placeholder="Paste IRP IRN hash" className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-[10px]" />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-700">IRN Ack No</span>
                    <input value={irnAckNo} onChange={(e) => setIrnAckNo(e.target.value)} placeholder="Ack No" className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-700">IRN Ack Date</span>
                    <input value={irnAckDate} onChange={(e) => setIrnAckDate(e.target.value)} placeholder="DD-MM-YYYY" className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                  </label>
                  <label className="sm:col-span-2 space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-700">Signed e-Invoice QR Payload (or Image Data URL)</span>
                    <input value={irnSignedQr} onChange={(e) => setIrnSignedQr(e.target.value)} placeholder="Official IRP Signed QR JWT string" className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-[10px]" />
                  </label>
                  <label className="sm:col-span-2 space-y-0.5">
                    <span className="text-[10px] font-semibold text-slate-700">E-Way Bill QR Payload (Optional)</span>
                    <input value={ewayQrPayload} onChange={(e) => setEwayQrPayload(e.target.value)} placeholder="EWBNO/GSTIN/DATE" className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-[10px]" />
                  </label>
                </>
              )}
              {publicShareId && (
                <div className="sm:col-span-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[10.5px]">
                  <span className="font-mono text-emerald-900">
                    Public Smart Invoice ULID: <strong>{publicShareId}</strong>
                  </span>
                  <a
                    href={`/i/${encodeURIComponent(publicShareId)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-bold text-[#4c3cce] hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" /> Open Public Link / Re-Download
                  </a>
                </div>
              )}
              <label className="space-y-0.5">
                <span className="text-[10px] font-semibold text-slate-700">Audit Verification</span>
                <select value={auditStatus} onChange={(e) => setAuditStatus(e.target.value)} className="w-full rounded border border-slate-300 bg-white px-2 py-1">
                  <option value="NOT_VERIFIED">Not Verified</option>
                  <option value="VERIFIED">Verified</option>
                  <option value="INTERNAL_OBS_PENDING">Internal Obs (Pending)</option>
                  <option value="INTERNAL_OBS_CLARIFIED">Internal Obs (Clarified)</option>
                  <option value="EXTERNAL_CLAR_PENDING">External Clar (Pending)</option>
                  <option value="EXTERNAL_CLAR_CLARIFIED">External Clar (Clarified)</option>
                </select>
              </label>
              <label className="sm:col-span-2 space-y-0.5">
                <span className="text-[10px] font-semibold text-slate-700">Narration</span>
                <input value={narration} onChange={(e) => setNarration(e.target.value)} className="w-full rounded border border-slate-300 bg-white px-2 py-1" />
              </label>
              <label className="sm:col-span-2 space-y-0.5">
                <span className="text-[10px] font-semibold text-slate-700">Auditor Note</span>
                <input value={auditNote} onChange={(e) => setAuditNote(e.target.value)} placeholder="Auditor remarks or observation note..." className="w-full rounded border border-slate-300 bg-white px-2 py-1" />
              </label>
            </fieldset>

            {/* Dual-Currency Inventory Items Table (Hidden when empty on non-inventory vouchers until toggled!) */}
            {(invLines.length > 0 || expandStockItems || showAllOptional) && (
              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="px-3 py-2 bg-slate-100 font-bold text-slate-700 flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5 text-[#4c3cce]" />
                    Stock Item Allocations ({invLines.length})
                    {isDualCurrency && (
                      <span className="rounded bg-amber-100 text-amber-900 border border-amber-300 px-1.5 py-0.5 text-[10px] font-mono">
                        Dual Currency: {currencyCode} ↔ INR
                      </span>
                    )}
                    {invDirty && (
                      <span className="rounded bg-indigo-600 text-white px-1.5 py-0.5 text-[10px]">Modified</span>
                    )}
                  </span>
                  {!isReadOnly && (
                    <button
                      type="button"
                      onClick={() => {
                        setInvLines((prev) => [
                          ...prev,
                          {
                            item_name: "",
                            godown_name: "Main Location",
                            hsn_code: "",
                            gst_rate: 18,
                            qty: 1,
                            billed_qty: 1,
                            unit_code: "PCS",
                            alt_qty: 0,
                            alt_unit_code: "",
                            rate: 0,
                            rate_unit_code: "PCS",
                            discount_pct: 0,
                            taxable_amount: 0,
                            assessable_value: 0,
                            currency_code: currencyCode,
                            exchange_rate: exchangeRate,
                            forex_amount: 0,
                          },
                        ]);
                        setInvDirty(true);
                      }}
                      className="inline-flex items-center gap-1 rounded bg-[#4c3cce] text-white px-2 py-0.5 text-[10px] font-bold"
                    >
                      <Plus className="h-3 w-3" /> Add Item
                    </button>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-[11px]">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-1.5 px-2 text-left">Item</th>
                        <th className="py-1.5 px-1.5 text-left">HSN</th>
                        <th className="py-1.5 px-1 text-right">GST%</th>
                        <th className="py-1.5 px-1.5 text-right">Qty</th>
                        <th className="py-1.5 px-1 text-left">Unit</th>
                        {isDualCurrency && (
                          <>
                            <th className="py-1.5 px-1.5 text-right text-amber-900">FX Rate ({currSym(currencyCode)})</th>
                            <th className="py-1.5 px-1.5 text-right text-amber-900">FX Amt ({currencyCode})</th>
                            <th className="py-1.5 px-1.5 text-right text-amber-900">Exch ₹/{currencyCode}</th>
                          </>
                        )}
                        <th className="py-1.5 px-1.5 text-right">Rate (₹)</th>
                        <th className="py-1.5 px-1.5 text-right">Taxable (₹)</th>
                        {isDualCurrency && <th className="py-1.5 px-1.5 text-right text-indigo-800">Assessable (₹)</th>}
                        {!isReadOnly && <th className="py-1.5 px-1 text-center">Del</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono">
                      {invLines.map((il, idx) => {
                        const lSym = currSym(il.currency_code || currencyCode);
                        const fxUnitRate =
                          il.qty > 0 && il.forex_amount > 0 ? il.forex_amount / il.qty : 0;
                        return (
                          <tr key={idx} className={isReadOnly ? "" : "bg-white hover:bg-indigo-50/30"}>
                            <td className="py-1 px-2 font-sans font-semibold text-slate-800 min-w-[180px]">
                              {isReadOnly ? (
                                <>
                                  {il.item_name}
                                  <div className="text-[10px] text-slate-500 font-normal">
                                    Godown: {il.godown_name}
                                    {il.alt_qty > 0 && il.alt_unit_code ? ` • Alt: ${il.alt_qty} ${il.alt_unit_code}` : ""}
                                  </div>
                                </>
                              ) : (
                                <div className="relative">
                                  <input
                                    value={il.item_name}
                                    onFocus={() => setItemSuggestRow(idx)}
                                    onBlur={() => setTimeout(() => setItemSuggestRow((cur) => (cur === idx ? null : cur)), 180)}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setItemSuggestRow(idx);
                                      setInvLines((p) => p.map((r, i) => (i === idx ? { ...r, item_name: val } : r)));
                                      setInvDirty(true);
                                    }}
                                    placeholder="Type item name (typo suggestions)"
                                    className="w-full rounded border border-slate-300 px-1.5 py-0.5 font-sans text-[11px]"
                                  />
                                  {itemSuggestRow === idx && itemSuggestions.length > 0 && (
                                    <div className="absolute left-0 top-full z-50 mt-0.5 w-72 max-w-[90vw] rounded-lg border border-indigo-200 bg-white shadow-xl max-h-48 overflow-y-auto divide-y divide-slate-100">
                                      {itemSuggestions.map((it) => (
                                        <button
                                          key={it.id}
                                          type="button"
                                          onMouseDown={(e) => {
                                            e.preventDefault();
                                            setInvLines((p) =>
                                              p.map((r, i) =>
                                                i === idx
                                                  ? {
                                                      ...r,
                                                      item_name: it.name,
                                                      ...(it.hsn_code ? { hsn_code: it.hsn_code } : {}),
                                                      ...(it.gst_rate !== undefined && it.gst_rate !== "" ? { gst_rate: Number(it.gst_rate) || r.gst_rate } : {}),
                                                      ...(it.unit ? { unit_code: it.unit } : {}),
                                                    }
                                                  : r
                                              )
                                            );
                                            setInvDirty(true);
                                            setItemSuggestRow(null);
                                          }}
                                          className="w-full px-2.5 py-1.5 text-left hover:bg-indigo-50 flex items-center justify-between gap-2 text-[10.5px]"
                                        >
                                          <span className="font-semibold text-slate-900 truncate">{it.name}</span>
                                          <span className="shrink-0 font-mono text-[9.5px] text-slate-500">
                                            {it.hsn_code ? `HSN ${it.hsn_code}` : ""}{it.gst_rate ? ` • ${it.gst_rate}%` : ""}
                                          </span>
                                        </button>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="py-1 px-1.5 text-rose-700">
                              {isReadOnly ? (
                                il.hsn_code || "—"
                              ) : (
                                <input
                                  value={il.hsn_code}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setInvLines((p) => p.map((r, i) => (i === idx ? { ...r, hsn_code: val } : r)));
                                    setInvDirty(true);
                                  }}
                                  className="w-20 rounded border border-slate-300 px-1 py-0.5 text-[11px]"
                                />
                              )}
                            </td>
                            <td className="py-1 px-1 text-right">
                              {isReadOnly ? (
                                `${il.gst_rate}%`
                              ) : (
                                <input
                                  type="number"
                                  value={il.gst_rate}
                                  onChange={(e) => {
                                    const val = Number(e.target.value) || 0;
                                    setInvLines((p) => p.map((r, i) => (i === idx ? { ...r, gst_rate: val } : r)));
                                    setInvDirty(true);
                                  }}
                                  className="w-12 rounded border border-slate-300 px-1 py-0.5 text-right text-[11px]"
                                />
                              )}
                            </td>
                            <td className="py-1 px-1.5 text-right">
                              {isReadOnly ? (
                                il.qty
                              ) : (
                                <input
                                  type="number"
                                  step="0.0001"
                                  value={il.qty}
                                  onChange={(e) => {
                                    const q = Number(e.target.value) || 0;
                                    setInvLines((p) =>
                                      p.map((r, i) => {
                                        if (i !== idx) return r;
                                        const discFactor = Math.max(0, 1 - Number(r.discount_pct || 0) / 100);
                                        const fxUnit = r.qty > 0 && r.forex_amount > 0 ? r.forex_amount / r.qty : 0;
                                        const nextFx = fxUnit > 0 ? Number((q * fxUnit).toFixed(4)) : r.forex_amount;
                                        const nextInr =
                                          nextFx > 0 && r.exchange_rate > 0 && r.currency_code !== "INR"
                                            ? Number((nextFx * r.exchange_rate).toFixed(2))
                                            : Number((q * r.rate * discFactor).toFixed(2));
                                        return { ...r, qty: q, billed_qty: q, forex_amount: nextFx, taxable_amount: nextInr };
                                      })
                                    );
                                    setInvDirty(true);
                                  }}
                                  className="w-20 rounded border border-slate-300 px-1 py-0.5 text-right text-[11px]"
                                />
                              )}
                            </td>
                            <td className="py-1 px-1">
                              {isReadOnly ? (
                                il.unit_code
                              ) : (
                                <input
                                  value={il.unit_code}
                                  onChange={(e) => {
                                    const val = e.target.value.toUpperCase();
                                    setInvLines((p) => p.map((r, i) => (i === idx ? { ...r, unit_code: val } : r)));
                                    setInvDirty(true);
                                  }}
                                  className="w-12 rounded border border-slate-300 px-1 py-0.5 uppercase text-[11px]"
                                />
                              )}
                            </td>
                            {isDualCurrency && (
                              <>
                                <td className="py-1 px-1.5 text-right text-amber-900">
                                  {fxUnitRate > 0 ? `${lSym}${fxUnitRate.toFixed(4)}` : "—"}
                                </td>
                                <td className="py-1 px-1.5 text-right text-amber-900 font-bold">
                                  {isReadOnly ? (
                                    il.forex_amount > 0 ? `${lSym}${fmt(il.forex_amount, 2)}` : "—"
                                  ) : (
                                    <input
                                      type="number"
                                      step="0.01"
                                      value={il.forex_amount}
                                      onChange={(e) => {
                                        const fxAmt = Math.max(0, Number(e.target.value) || 0);
                                        setInvLines((p) =>
                                          p.map((r, i) => {
                                            if (i !== idx) return r;
                                            const fxRateUse = r.exchange_rate > 0 && r.currency_code !== "INR" ? r.exchange_rate : exchangeRate;
                                            const inrAmt = Number((fxAmt * fxRateUse).toFixed(2));
                                            const unitInr = r.qty > 0 ? Number((inrAmt / r.qty).toFixed(4)) : r.rate;
                                            return {
                                              ...r,
                                              currency_code: currencyCode !== "INR" ? currencyCode : r.currency_code,
                                              exchange_rate: fxRateUse,
                                              forex_amount: fxAmt,
                                              taxable_amount: inrAmt,
                                              rate: unitInr,
                                            };
                                          })
                                        );
                                        setInvDirty(true);
                                      }}
                                      className="w-24 rounded border border-amber-300 bg-amber-50/40 px-1 py-0.5 text-right text-[11px]"
                                    />
                                  )}
                                </td>
                                <td className="py-1 px-1.5 text-right text-amber-800">
                                  {isReadOnly ? (
                                    il.exchange_rate > 0 && (il.currency_code || currencyCode) !== "INR" ? il.exchange_rate.toFixed(4) : "—"
                                  ) : (
                                    <input
                                      type="number"
                                      step="0.0001"
                                      value={il.exchange_rate}
                                      onChange={(e) => {
                                        const fxR = Math.max(0.0001, Number(e.target.value) || 1);
                                        setInvLines((p) =>
                                          p.map((r, i) => {
                                            if (i !== idx) return r;
                                            const inrAmt = r.forex_amount > 0 ? Number((r.forex_amount * fxR).toFixed(2)) : r.taxable_amount;
                                            const unitInr = r.qty > 0 && r.forex_amount > 0 ? Number((inrAmt / r.qty).toFixed(4)) : r.rate;
                                            return { ...r, exchange_rate: fxR, taxable_amount: inrAmt, rate: unitInr };
                                          })
                                        );
                                        setInvDirty(true);
                                      }}
                                      className="w-20 rounded border border-amber-300 bg-amber-50/40 px-1 py-0.5 text-right text-[11px]"
                                    />
                                  )}
                                </td>
                              </>
                            )}
                            <td className="py-1 px-1.5 text-right">
                              {isReadOnly ? (
                                fmt(il.rate)
                              ) : (
                                <input
                                  type="number"
                                  step="0.01"
                                  value={il.rate}
                                  onChange={(e) => {
                                    const rt = Number(e.target.value) || 0;
                                    setInvLines((p) =>
                                      p.map((r, i) => {
                                        if (i !== idx) return r;
                                        const discFactor = Math.max(0, 1 - Number(r.discount_pct || 0) / 100);
                                        const nextTaxable = Number((r.qty * rt * discFactor).toFixed(2));
                                        const nextForex =
                                          r.currency_code && r.currency_code !== "INR" && r.exchange_rate > 0
                                            ? Number((nextTaxable / r.exchange_rate).toFixed(4))
                                            : r.forex_amount;
                                        return { ...r, rate: rt, taxable_amount: nextTaxable, forex_amount: nextForex };
                                      })
                                    );
                                    setInvDirty(true);
                                  }}
                                  className="w-20 rounded border border-slate-300 px-1 py-0.5 text-right text-[11px]"
                                />
                              )}
                            </td>
                            <td className="py-1 px-1.5 text-right font-bold">
                              {isReadOnly ? (
                                fmt(il.taxable_amount)
                              ) : (
                                <input
                                  type="number"
                                  step="0.01"
                                  value={il.taxable_amount}
                                  onChange={(e) => {
                                    const tx = Number(e.target.value) || 0;
                                    setInvLines((p) => p.map((r, i) => (i === idx ? { ...r, taxable_amount: tx } : r)));
                                    setInvDirty(true);
                                  }}
                                  className="w-24 rounded border border-slate-300 px-1 py-0.5 text-right text-[11px]"
                                />
                              )}
                            </td>
                            {isDualCurrency && (
                              <td className="py-1 px-1.5 text-right text-indigo-800 font-semibold">
                                {isReadOnly ? (
                                  il.assessable_value > 0 ? fmt(il.assessable_value) : "—"
                                ) : (
                                  <input
                                    type="number"
                                    step="0.01"
                                    value={il.assessable_value}
                                    onChange={(e) => {
                                      const av = Number(e.target.value) || 0;
                                      setInvLines((p) => p.map((r, i) => (i === idx ? { ...r, assessable_value: av } : r)));
                                      setInvDirty(true);
                                    }}
                                    className="w-24 rounded border border-indigo-300 bg-indigo-50/40 px-1 py-0.5 text-right text-[11px]"
                                  />
                                )}
                              </td>
                            )}
                            {!isReadOnly && (
                              <td className="py-1 px-1 text-center">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setInvLines((p) => p.filter((_, i) => i !== idx));
                                    setInvDirty(true);
                                  }}
                                  className="text-rose-600 hover:text-rose-800 font-bold"
                                >
                                  ✕
                                </button>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className="bg-slate-100 border-t border-slate-200 font-mono font-bold text-[11px]">
                      <tr>
                        <td colSpan={isDualCurrency ? 6 : 5} className="py-1.5 px-2 text-right font-sans">
                          Item Totals:
                        </td>
                        {isDualCurrency && (
                          <>
                            <td className="py-1.5 px-1.5 text-right text-amber-950">
                              {sym}{fmt(totalForexSum, 2)}
                            </td>
                            <td className="py-1.5 px-1.5 text-right text-amber-800">
                              @{exchangeRate.toFixed(4)}
                            </td>
                          </>
                        )}
                        <td className="py-1.5 px-1.5 text-right">—</td>
                        <td className="py-1.5 px-1.5 text-right">₹{fmt(totalInvInrSum)}</td>
                        {isDualCurrency && (
                          <td className="py-1.5 px-1.5 text-right text-indigo-900">
                            ₹{fmt(totalInvAssessSum)}
                          </td>
                        )}
                        {!isReadOnly && <td />}
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            )}

            {/* Double-Entry Accounting Ledger Lines */}
            <div className={`rounded-xl border overflow-hidden ${fieldErrors.lines ? "border-rose-500 ring-2 ring-rose-300" : "border-slate-200"}`}>
              <div className="px-3 py-2 bg-slate-100 font-bold text-slate-700 flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5">
                  <FileText className="h-3.5 w-3.5 text-[#4c3cce]" />
                  Accounting Ledger Lines ({jLines.length})
                  {jlDirty && (
                    <span className="rounded bg-indigo-600 text-white px-1.5 py-0.5 text-[10px]">Modified</span>
                  )}
                </span>
                <span className={`font-mono text-[11px] ${isBalanced ? "text-emerald-700" : "text-rose-700"}`}>
                  Dr: ₹{fmt(totalDr)} • Cr: ₹{fmt(totalCr)} {isBalanced ? "✓ Balanced" : `⚠ Diff: ₹${fmt(Math.abs(totalDr - totalCr))}`}
                </span>
              </div>
              <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-1.5 px-3 text-left">Ledger</th>
                    <th className="py-1.5 px-3 text-left">Description</th>
                    <th className="py-1.5 px-3 text-right">Debit (₹)</th>
                    <th className="py-1.5 px-3 text-right">Credit (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {jLines.map((jl, idx) => (
                    <tr key={idx}>
                      <td className="py-1.5 px-3 font-semibold text-slate-800">{jl.account_name}</td>
                      <td className="py-1.5 px-3 text-slate-500">
                        {isReadOnly ? (
                          jl.description || "—"
                        ) : (
                          <input
                            value={jl.description}
                            onChange={(e) => {
                              const val = e.target.value;
                              setJLines((p) => p.map((r, i) => (i === idx ? { ...r, description: val } : r)));
                              setJlDirty(true);
                            }}
                            className="w-full rounded border border-slate-300 px-1.5 py-0.5 text-[11px]"
                          />
                        )}
                      </td>
                      <td className="py-1.5 px-3 text-right font-mono text-emerald-700">
                        {isReadOnly ? (
                          jl.debit > 0 ? fmt(jl.debit) : "—"
                        ) : (
                          <input
                            type="number"
                            step="0.01"
                            value={jl.debit}
                            onChange={(e) => {
                              const val = Number(e.target.value) || 0;
                              setJLines((p) => p.map((r, i) => (i === idx ? { ...r, debit: val } : r)));
                              setJlDirty(true);
                            }}
                            className="w-28 rounded border border-slate-300 px-1.5 py-0.5 text-right text-[11px]"
                          />
                        )}
                      </td>
                      <td className="py-1.5 px-3 text-right font-mono text-rose-700">
                        {isReadOnly ? (
                          jl.credit > 0 ? fmt(jl.credit) : "—"
                        ) : (
                          <input
                            type="number"
                            step="0.01"
                            value={jl.credit}
                            onChange={(e) => {
                              const val = Number(e.target.value) || 0;
                              setJLines((p) => p.map((r, i) => (i === idx ? { ...r, credit: val } : r)));
                              setJlDirty(true);
                            }}
                            className="w-28 rounded border border-slate-300 px-1.5 py-0.5 text-right text-[11px]"
                          />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>

            {/* Linked Attachments */}
            <div className="rounded-xl border border-slate-200 p-3 bg-slate-50 space-y-1">
              <div className="font-bold text-slate-700 flex items-center gap-1">
                <Paperclip className="h-3.5 w-3.5" /> Linked Attachments ({data.attachments?.length ?? 0})
              </div>
              {(data.attachments ?? []).length === 0 ? (
                <div className="text-slate-500">No linked documents.</div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {(data.attachments ?? []).map((att, i) => (
                    <a
                      key={att.id}
                      href={att.web_view_link}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded border border-indigo-200 bg-white px-2 py-0.5 text-[#4c3cce] font-semibold hover:bg-indigo-50"
                    >
                      {i + 1}: {att.file_name}
                    </a>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Bottom Action Bar */}
        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 space-y-2">
          {v && (
            <div className="flex flex-wrap items-center gap-1.5 pb-1.5 border-b border-slate-200 text-[10.5px]">
              <span className={`inline-flex items-center gap-1 font-bold whitespace-nowrap ${(data?.attachments?.length ?? 0) > 0 ? "text-emerald-800" : "text-slate-500"}`}>
                <Paperclip className="h-3 w-3 shrink-0" />
                Attached Docs ({data?.attachments?.length ?? 0}):
              </span>
              {(data?.attachments ?? []).map((att) => (
                <a
                  key={att.id}
                  href={att.web_view_link}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 max-w-[230px] truncate rounded-full border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-0.5 font-semibold text-emerald-900"
                  title={`Open ${att.file_name}`}
                >
                  <Paperclip className="h-2.5 w-2.5 shrink-0 text-emerald-700" />
                  <span className="truncate">{att.file_name}</span>
                  <span className="shrink-0 text-emerald-700">↗</span>
                </a>
              ))}
              <label
                className="inline-flex items-center gap-1 rounded-full border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-0.5 font-bold text-[#4c3cce] cursor-pointer whitespace-nowrap"
                title="Attach one or more PDF, Image, Excel, or CSV documents to this voucher"
              >
                <Plus className="h-2.5 w-2.5 shrink-0" />
                {attUploadBusy ? "Uploading..." : "Attach Doc(s)"}
                <input
                  type="file"
                  multiple
                  disabled={attUploadBusy}
                  accept=".pdf,.jpg,.jpeg,.png,.webp,.xlsx,.xls,.csv,.doc,.docx,.txt,.xml"
                  className="hidden"
                  onChange={(e) => {
                    void handleUploadMoreAttachments(e.target.files);
                    e.currentTarget.value = "";
                  }}
                />
              </label>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
          {!isReadOnly ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {v &&
                v.status !== "CANCELLED" &&
                INTERCOMPANY_MIRROR_TYPES.has(String(v.voucher_type || "").toUpperCase()) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setShowIcMirrorModal(true)}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-400 bg-indigo-50 hover:bg-indigo-100 px-3 py-1.5 font-bold text-indigo-900"
                    title="Mirror this Sales / Purchase / Credit Note / Debit Note / Journal voucher to a sibling subsidiary company (Banking excluded)"
                  >
                    <ArrowLeftRight className="h-3.5 w-3.5" /> Inter-Co Mirror
                  </button>
                )}
              <button
                type="button"
                disabled={busy || !v}
                onClick={() => void runAction({ action: "duplicate_voucher" }, "Voucher duplicated as DRAFT.", true)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 px-3 py-1.5 font-semibold text-slate-700"
              >
                <Copy className="h-3.5 w-3.5" /> Duplicate Vch
              </button>
              <button
                type="button"
                disabled={busy || !v}
                onClick={() => {
                  if (!window.confirm(`Cancel voucher ${v?.voucher_number || ""}? Stock & ledger impact will be reversed.`)) return;
                  void runAction({ action: "update_voucher_status", status: "CANCELLED" }, "Voucher cancelled.", true);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 px-3 py-1.5 font-semibold text-amber-900"
              >
                <XCircle className="h-3.5 w-3.5" /> Cancel Vch
              </button>
              <button
                type="button"
                disabled={busy || !v}
                onClick={() => void handleDelete()}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-rose-50 hover:bg-rose-100 px-3 py-1.5 font-semibold text-rose-800"
              >
                <Trash2 className="h-3.5 w-3.5" /> Delete
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {v &&
                v.status !== "CANCELLED" &&
                INTERCOMPANY_MIRROR_TYPES.has(String(v.voucher_type || "").toUpperCase()) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setShowIcMirrorModal(true)}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-400 bg-indigo-50 hover:bg-indigo-100 px-3 py-1.5 font-bold text-indigo-900"
                    title="Retroactively mirror this Sales / Purchase / Credit Note / Debit Note / Journal voucher to a sibling subsidiary company (Banking excluded)"
                  >
                    <ArrowLeftRight className="h-3.5 w-3.5" /> Inter-Co Mirror
                  </button>
                )}
              <span className="text-[11px] font-semibold text-sky-800">
                Safe Read-Only Mode active • No changes can be saved here.
              </span>
            </div>
          )}
          <div className="flex items-center gap-2">
            {v && ["SALES", "PURCHASE", "CREDIT_NOTE", "DEBIT_NOTE"].includes(v.voucher_type) && (
              <a
                href={`/api/gst/eway-period-json?tenantId=${encodeURIComponent(tenantId)}&entityId=${encodeURIComponent(v.entity_id)}&voucherId=${encodeURIComponent(v.id)}`}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-400 bg-emerald-50 hover:bg-emerald-100 px-3 py-1.5 font-semibold text-emerald-900"
                title="Download NIC E-Way Bill Bulk Upload JSON (v1.0.0621) with ERP Item Name + BOE Description"
              >
                <Download className="h-3.5 w-3.5" /> E-Way JSON
              </a>
            )}
            {ewayBillNo && (
              <>
              <button
                type="button"
                onClick={async () => {
                  const vHdr = data?.voucher;
                  if (!vHdr) return;
                  try {
                    const res = await fetch("/api/gst/gsp", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        action: "ewaybill_pdf",
                        entityId: vHdr.entity_id,
                        ewaybillNo: ewayBillNo.replace(/\s+/g, ""),
                        printType: "detailed",
                        testMode: false,
                      }),
                    });
                    const j = await res.json().catch(() => ({}));
                    if (!res.ok || !j.pdfBase64) throw new Error(String(j.error || "Official NIC PDF unavailable"));
                    const bin = atob(String(j.pdfBase64));
                    const bytes = new Uint8Array(bin.length);
                    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                    const blob = new Blob([bytes], { type: "application/pdf" });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = `Official_EWB_${ewayBillNo.replace(/\s+/g, "")}.pdf`;
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    setTimeout(() => URL.revokeObjectURL(url), 1500);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "Failed to fetch official NIC E-Way PDF");
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 px-3 py-1.5 font-semibold text-indigo-900"
              >
                <Download className="h-3.5 w-3.5" /> Official NIC PDF
              </button>
              <button
                type="button"
                onClick={async () => {
                  const vHdr = data?.voucher;
                  if (!vHdr) return;
                  const remStr = window.prompt(`Extend E-Way Bill ${ewayBillNo}\nEnter remaining distance (km):`, String(vHdr.distance_km || 100));
                  if (!remStr) return;
                  const reason = window.prompt("Extension reason remark (e.g. Transit delay):", "Transit delay extension");
                  if (!reason) return;
                  try {
                    const res = await fetch("/api/gst/gsp", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        action: "ewaybill_extend",
                        entityId: vHdr.entity_id,
                        ewaybillNo: ewayBillNo.replace(/\s+/g, ""),
                        fromPlace: vHdr.place_of_supply || "Delhi",
                        fromPincode: vHdr.from_pincode || vHdr.to_pincode || "",
                        remainingDistance: Number(remStr) || 100,
                        consignmentStatus: vehicleNo.trim() ? "M" : "T",
                        vehicleNo: vehicleNo.trim().toUpperCase(),
                        transitType: "R",
                        extensionReasonCode: 4,
                        extensionRemark: reason,
                        testMode: false,
                      }),
                    });
                    const j = await res.json().catch(() => ({}));
                    if (!res.ok) throw new Error(String(j.error || "Extension failed"));
                    if (j.ewayValidUntil) setEwayValidUntil(String(j.ewayValidUntil));
                    setError(null);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "E-Way Bill extension failed");
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-300 bg-sky-50 hover:bg-sky-100 px-3 py-1.5 font-semibold text-sky-900"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Extend EWB
              </button>
              <button
                type="button"
                onClick={async () => {
                  const vHdr = data?.voucher;
                  if (!vHdr) return;
                  if (!window.confirm(`Cancel E-Way Bill ${ewayBillNo} on NIC portal? Allowed only within 24h and is irreversible.`)) return;
                  const remark = window.prompt("Cancel reason remark:", "Data entry mistake") || "Data entry mistake";
                  try {
                    const res = await fetch("/api/gst/gsp", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        action: "ewaybill_cancel",
                        entityId: vHdr.entity_id,
                        ewaybillNo: ewayBillNo.replace(/\s+/g, ""),
                        cancelReasonCode: "3",
                        cancelRemark: remark,
                        testMode: false,
                      }),
                    });
                    const j = await res.json().catch(() => ({}));
                    if (!res.ok) throw new Error(String(j.error || "Cancellation failed"));
                    setEwayBillNo("");
                    setError(null);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "E-Way Bill cancellation failed");
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-rose-50 hover:bg-rose-100 px-3 py-1.5 font-semibold text-rose-800"
              >
                <XCircle className="h-3.5 w-3.5" /> Cancel EWB
              </button>
              <button
                type="button"
                onClick={() => {
                  const vHdr = data?.voucher;
                  if (!vHdr) return;
                  const isImpBoeHdr = vHdr.voucher_type === "PURCHASE" && Boolean(vHdr.is_import || vHdr.bill_of_entry_no);
                  const isPartAOnlyHdr = Boolean(transporterId.trim() && !vehicleNo.trim());
                  const effDocDate = isImpBoeHdr ? vHdr.bill_of_entry_date || vHdr.posting_date : vHdr.posting_date;
                  void downloadEwayBillPdf({
                    format: "nic_portal",
                    ewayBillNo,
                    ewayDate: ewayDate || effDocDate,
                    generatedBy: vHdr.party_gstin || "ERP",
                    validUntil:
                      ewayValidUntil && ewayValidUntil.toLowerCase() !== "not set"
                        ? ewayValidUntil
                        : isPartAOnlyHdr
                          ? "Pending Part-B (Transporter updates vehicle)"
                          : effDocDate,
                    distanceKm: vHdr.distance_km ?? 0,
                    supplyType: isImpBoeHdr
                      ? "Inward - Import"
                      : vHdr.voucher_type === "SALES"
                        ? "Outward - Supply"
                        : "Inward - Supply",
                    transactionType: isImpBoeHdr ? "Bill From - Dispatch From" : "Regular",
                    docType: isImpBoeHdr ? "Bill of Entry (BOE)" : "Tax Invoice",
                    docNo: isImpBoeHdr ? vHdr.bill_of_entry_no || vHdr.voucher_number : vHdr.voucher_number,
                    docDate: effDocDate,
                    supplierGstin: isImpBoeHdr ? "URP" : vHdr.voucher_type === "SALES" ? "" : vHdr.party_gstin || "URP",
                    supplierName: vHdr.voucher_type === "SALES" ? "" : vHdr.party_name || "",
                    dispatchFromAddress: "",
                    dispatchPlace: vHdr.place_of_supply || "",
                    dispatchPincode: vHdr.from_pincode || "",
                    recipientGstin: vHdr.voucher_type === "SALES" ? vHdr.party_gstin || "URP" : "",
                    recipientName: vHdr.voucher_type === "SALES" ? vHdr.party_name || "" : "",
                    shipToAddress: "",
                    deliveryPlace: vHdr.place_of_supply || "",
                    deliveryPincode: vHdr.to_pincode || "",
                    taxableValue: Number(vHdr.taxable_amount || 0),
                    cgstAmt: Number(vHdr.cgst_amount || 0),
                    sgstAmt: Number(vHdr.sgst_amount || 0),
                    igstAmt: Number(vHdr.igst_amount || 0),
                    cessAmt: Number(vHdr.cess_amount || 0),
                    totalValue: Number(vHdr.total_amount || 0),
                    mainHsnCode: invLines[0]?.hsn_code || "",
                    mainHsnDesc: invLines[0]?.item_name || "",
                    items: invLines.map((il) => ({
                      hsnCode: il.hsn_code,
                      name: il.item_name,
                      qty: il.qty,
                      unit: il.unit_code,
                      taxableAmount: il.taxable_amount,
                      cgstRate: Number(vHdr.igst_amount || 0) > 0 ? 0 : il.gst_rate / 2,
                      sgstRate: Number(vHdr.igst_amount || 0) > 0 ? 0 : il.gst_rate / 2,
                      igstRate: Number(vHdr.igst_amount || 0) > 0 ? il.gst_rate : 0,
                    })),
                    mode: isPartAOnlyHdr ? "Not Applicable" : "Road",
                    transporterId,
                    transporterName,
                    vehicleNo: isPartAOnlyHdr ? "" : vehicleNo,
                    ewayQrPayload,
                  });
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 px-3 py-1.5 font-semibold text-amber-900"
              >
                <Download className="h-3.5 w-3.5" /> E-Way PDF
              </button>
              </>
            )}
            {publicShareId && (
              <a
                href={`/i/${encodeURIComponent(publicShareId)}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-3 py-1.5 font-semibold text-emerald-800"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Invoice Link
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700"
            >
              {isReadOnly ? "Close" : "Quit"}
            </button>
            {isReadOnly ? (
              <button
                type="button"
                onClick={() => setModalMode("alter")}
                className="inline-flex items-center gap-1 rounded-lg bg-amber-500 hover:bg-amber-400 px-4 py-1.5 font-bold text-slate-950"
              >
                <Pencil className="h-3.5 w-3.5" /> Alter This Entry
              </button>
            ) : (
              <button
                type="button"
                disabled={busy || !v || (jlDirty && !isBalanced)}
                onClick={() => void handleSaveFullAlteration()}
                className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] disabled:opacity-60 px-4 py-1.5 font-semibold text-white"
              >
                {busy ? "Saving..." : "Accept & Save Alteration"}
              </button>
            )}
          </div>
          </div>
        </div>
      </div>
      {showIcMirrorModal && v && (
        <InterCompanyMirrorModal
          tenantId={tenantId}
          sourceVoucherId={v.id}
          mode="manual"
          onClose={() => setShowIcMirrorModal(false)}
          onMirrored={(_res, msg) => {
            setInfoMsg(msg);
            onMutated?.(msg);
          }}
        />
      )}
    </div>
  );
}
