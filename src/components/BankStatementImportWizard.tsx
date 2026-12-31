"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  FileSpreadsheet,
  Landmark,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import type { Entity } from "@/db/schema";
import type {
  BankEntityMatchInfo,
  BankEntryType,
  BankPredictedRow,
  CandidateLedgerSuggestion,
  LedgerPredictionSource,
} from "@/lib/bank-ledger-predictor";
import { auditBankEntryRow } from "@/lib/document-entry-auditor";
import { filterAndRankFuzzy } from "@/lib/fuzzy-match";

export interface BankAccountOption {
  id: string;
  entity_id: string | null;
  gl_code: string;
  name: string;
  account_group?: string;
  sub_group?: string;
  is_bank_account?: boolean;
  bank_name?: string;
  bank_account_no?: string;
  bank_ifsc?: string;
  tally_original_name?: string;
}

interface ReviewRow {
  rowKey: string;
  suspenseId?: string | null;
  date: string;
  partyName: string;
  amount: string;
  type: BankEntryType;
  narration: string;
  refNo: string;
  paymentMode: string;
  targetAccountId: string | null;
  targetAccountName: string;
  targetGlCode: string;
  createNewLedger: boolean;
  newLedgerGroup: "ASSET" | "LIABILITY" | "REVENUE" | "EXPENSE";
  newLedgerSubGroup: string;
  confidence: number;
  reason: string;
  source: LedgerPredictionSource;
  topCandidates: CandidateLedgerSuggestion[];
  possibleDuplicate: BankPredictedRow["possibleDuplicate"];
  confirmed: boolean;
  userEditedLedger: boolean;
}

interface ParsedHeaderMeta {
  fileName: string;
  format: string;
  usedOcr: boolean;
  extractionMethod?: string;
  pagesScanned?: number;
  reconciliation?: {
    openingBalance: number | null;
    closingBalance: number | null;
    computedClosingBalance: number | null;
    totalWithdrawals: number;
    totalDeposits: number;
    expectedWithdrawals: number | null;
    expectedDeposits: number | null;
    balanceVerified: boolean;
    difference: number | null;
    verifiedRows: number;
    totalRows: number;
  } | null;
  warning: string | null;
  detectedBank: string;
  detectedCompanyName: string;
  detectedGstin: string;
  detectedPan: string;
  detectedAccountNo: string;
  detectedIfsc: string;
  periodFrom: string;
  periodTo: string;
  openingBalance: number | null;
  closingBalance: number | null;
  matchedEntity: BankEntityMatchInfo | null;
}

interface PostedSummary {
  postedCount: number;
  createdLedgersCount: number;
  paymentCount: number;
  receiptCount: number;
  totalPaymentAmount: number;
  totalReceiptAmount: number;
  modelLearnedCount?: number;
  mappedFile?: { fileName: string; mappedCount: number; sampleViewUrl: string; provider: string } | null;
  vouchers: Array<{
    id: string;
    voucherNumber: string;
    type: BankEntryType;
    date: string;
    partyName: string;
    ledgerName: string;
    amount: number;
  }>;
}

interface BankModelStatsUi {
  version: number;
  accuracyScore: number;
  samplesTrained: number;
  entityPartyPatterns: number;
  entityTokenPatterns: number;
  entityConfirmations: number;
}

const NEW_LEDGER_GROUPS: Array<{
  label: string;
  group: "ASSET" | "LIABILITY" | "REVENUE" | "EXPENSE";
  subGroup: string;
}> = [
  { label: "Sundry Creditors (Vendor)", group: "LIABILITY", subGroup: "Sundry Creditors" },
  { label: "Sundry Debtors (Customer)", group: "ASSET", subGroup: "Sundry Debtors" },
  { label: "Indirect Expenses", group: "EXPENSE", subGroup: "Indirect Expenses" },
  { label: "Direct Expenses", group: "EXPENSE", subGroup: "Direct Expenses" },
  { label: "Indirect Incomes", group: "REVENUE", subGroup: "Indirect Incomes" },
  { label: "Loans & Advances", group: "ASSET", subGroup: "Loans & Advances" },
  { label: "Unsecured Loans / Liabilities", group: "LIABILITY", subGroup: "Current Liabilities" },
];

function fmtInr(n: number): string {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function sourceLabel(src: LedgerPredictionSource): string {
  switch (src) {
    case "ML_MODEL":
      return "ML Learned";
    case "BANK_HISTORY":
      return "Past Bank Entry";
    case "VOUCHER_HISTORY":
      return "Past Voucher";
    case "PARTY_MASTER":
      return "Party Master";
    case "FUZZY_GL":
      return "GL Match";
    case "CONTRA_RULE":
      return "Cash / Contra";
    case "DOMAIN_RULE":
      return "Accounting Rule";
    default:
      return "New Ledger";
  }
}

function toReviewRow(p: BankPredictedRow): ReviewRow {
  const hasStrongMatch = Boolean(p.predictedLedgerId) && !p.suggestCreateNew;
  return {
    rowKey: p.rowKey,
    suspenseId: p.suspenseId ?? null,
    date: p.date || new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10),
    partyName: hasStrongMatch ? p.predictedLedgerName : p.partyName || "",
    amount: p.amount > 0 ? p.amount.toFixed(2) : "",
    type: p.type,
    narration: p.narration || "",
    refNo: p.refNo || "",
    paymentMode: p.paymentMode || "Bank Transfer",
    targetAccountId: hasStrongMatch ? p.predictedLedgerId : null,
    targetAccountName: hasStrongMatch ? p.predictedLedgerName : "",
    targetGlCode: hasStrongMatch ? p.predictedGlCode : "",
    createNewLedger: !hasStrongMatch && Boolean((p.partyName || "").trim()),
    newLedgerGroup: p.suggestedNewGroup || (p.type === "RECEIPT" ? "ASSET" : "LIABILITY"),
    newLedgerSubGroup:
      p.suggestedNewSubGroup || (p.type === "RECEIPT" ? "Sundry Debtors" : "Sundry Creditors"),
    confidence: p.confidence || 0,
    reason: p.reason || "",
    source: p.source,
    topCandidates: p.topCandidates ?? [],
    possibleDuplicate: p.possibleDuplicate ?? null,
    confirmed: false, // STRICT: NEVER auto-confirmed
    userEditedLedger: false,
  };
}

function isBankAcc(a: BankAccountOption): boolean {
  return (
    Boolean(a.is_bank_account) ||
    a.gl_code === "100200" ||
    /bank accounts?/i.test(a.sub_group || "") ||
    /\b(bank|hdfc|sbi|icici|axis|kotak|pnb|canara|bob|baroda|union|indusind|yes bank|idfc|federal|idbi)\b/i.test(
      `${a.name} ${a.sub_group ?? ""}`
    )
  );
}

function AutoWrapTextarea({
  value,
  onChange,
  onFocus,
  onKeyDown,
  placeholder,
  className,
  minRows = 2,
}: {
  value: string;
  onChange: (value: string, el: HTMLTextAreaElement) => void;
  onFocus?: (el: HTMLTextAreaElement) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  placeholder?: string;
  className: string;
  minRows?: number;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  const syncHeight = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  };

  useLayoutEffect(() => {
    syncHeight();
  }, [value]);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => syncHeight());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <textarea
      ref={ref}
      rows={minRows}
      value={value}
      onFocus={(e) => onFocus?.(e.currentTarget)}
      onKeyDown={onKeyDown}
      onChange={(e) => onChange(e.target.value, e.currentTarget)}
      placeholder={placeholder}
      className={`overflow-hidden resize-none whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-snug ${className}`}
    />
  );
}

export function BankStatementImportWizard({
  tenantId,
  entities,
  defaultEntityId,
  accounts,
  onRefresh,
  onNotify,
  onError,
  onOpenPendingSuspenseCountChange,
}: {
  tenantId: string;
  entities: Entity[];
  defaultEntityId?: string;
  accounts: BankAccountOption[];
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string | null) => void;
  onOpenPendingSuspenseCountChange?: (count: number) => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [busy, setBusy] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [meta, setMeta] = useState<ParsedHeaderMeta | null>(null);

  const initialEntId =
    (defaultEntityId && entities.some((e) => e.id === defaultEntityId) ? defaultEntityId : "") ||
    entities[0]?.id ||
    "";
  const [selectedEntityId, setSelectedEntityId] = useState(initialEntId);
  const [companyConfirmed, setCompanyConfirmed] = useState(false);
  const [selectedBankGlId, setSelectedBankGlId] = useState("");

  // Quick inline Bank GL creation
  const [showNewBankForm, setShowNewBankForm] = useState(false);
  const [newBankName, setNewBankName] = useState("");
  const [newBankAccNo, setNewBankAccNo] = useState("");
  const [newBankIfsc, setNewBankIfsc] = useState("");
  const [newBankOpening, setNewBankOpening] = useState("0");

  // Rows in review table
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [pendingSuspenseCount, setPendingSuspenseCount] = useState(0);
  const [postedSummary, setPostedSummary] = useState<PostedSummary | null>(null);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [pdfPassword, setPdfPassword] = useState("");
  const [autoAttachSourceFile, setAutoAttachSourceFile] = useState(true);
  const [attachProvider, setAttachProvider] = useState<"VPS_SERVER" | "GOOGLE_DRIVE" | "ONEDRIVE" | "DROPBOX">("VPS_SERVER");
  const [modelStats, setModelStats] = useState<BankModelStatsUi | null>(null);

  // Filters & search in Step 3
  const [filterMode, setFilterMode] = useState<
    "ALL" | "PAYMENT" | "RECEIPT" | "CONFIRMED" | "PENDING" | "NEW_LEDGER" | "DUPLICATE" | "ISSUES"
  >("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  // Active floating ledger picker (fixed-position so it never clips inside overflow-x-auto!)
  const [activePicker, setActivePicker] = useState<{
    rowKey: string;
    top: number;
    left: number;
    width: number;
    openUp: boolean;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveEntityId = selectedEntityId || entities[0]?.id || "";
  const activeEntity = entities.find((e) => e.id === effectiveEntityId) ?? entities[0] ?? null;

  const entityAccounts = useMemo(
    () => accounts.filter((a) => a.entity_id === effectiveEntityId),
    [accounts, effectiveEntityId]
  );
  const bankLedgers = useMemo(() => entityAccounts.filter(isBankAcc), [entityAccounts]);
  const activeBankGl =
    bankLedgers.find((b) => b.id === selectedBankGlId) ?? bankLedgers[0] ?? null;

  // Keep parent informed about pending suspense count on initial mount
  useEffect(() => {
    let active = true;
    fetch(`/api/accounting/bank-import?tenantId=${tenantId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!active || !json?.entries) return;
        const cnt = (json.entries as Array<{ status: string }>).filter((e) => e.status === "SUSPENSE").length;
        setPendingSuspenseCount(cnt);
        onOpenPendingSuspenseCountChange?.(cnt);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [tenantId, onOpenPendingSuspenseCountChange]);

  // Close floating ledger picker on scroll/resize/outside click
  useEffect(() => {
    if (!activePicker) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setActivePicker(null);
      }
    };
    const onOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-bank-ledger-picker]")) return;
      setActivePicker(null);
    };
    const onResize = () => setActivePicker(null);
    window.addEventListener("keydown", onKey, { capture: true });
    window.addEventListener("mousedown", onOutside);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("mousedown", onOutside);
      window.removeEventListener("resize", onResize);
    };
  }, [activePicker]);

  function openPickerForInput(rowKey: string, el: HTMLElement) {
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < 260 && rect.top > 260;
    setActivePicker({
      rowKey,
      top: openUp ? rect.top - 4 : rect.bottom + 4,
      left: Math.min(Math.max(8, rect.left), window.innerWidth - Math.max(320, rect.width) - 8),
      width: Math.max(310, Math.min(420, rect.width + 80)),
      openUp,
    });
  }

  async function handleFileUpload(file: File) {
    setBusy(true);
    setPostedSummary(null);
    onError(null);
    try {
      const fd = new FormData();
      fd.set("tenantId", tenantId);
      if (effectiveEntityId) fd.set("entityId", effectiveEntityId);
      if (activeBankGl?.name) fd.set("bankHint", activeBankGl.name);
      if (pdfPassword.trim()) fd.set("password", pdfPassword.trim());
      fd.set("mode", "preview");
      fd.set("file", file);

      const res = await fetch("/api/accounting/bank-import", { method: "POST", body: fd });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to read bank statement");

      const nextEntId = json.matchedEntity?.entityId || json.resolvedEntityId || effectiveEntityId;
      setSelectedEntityId(nextEntId);
      setSelectedBankGlId(json.matchedBankAccountId || "");
      setCompanyConfirmed(false);
      setUploadedFile(file);
      if (json.bankModelStats) setModelStats(json.bankModelStats as BankModelStatsUi);
      setMeta({
        fileName: json.fileName || file.name,
        format: json.format || "CSV_EXCEL",
        usedOcr: Boolean(json.usedOcr),
        extractionMethod: json.extractionMethod || json.format || "",
        pagesScanned: json.pagesScanned ?? 1,
        reconciliation: json.reconciliation ?? null,
        warning: json.warning ?? null,
        detectedBank: json.detectedBank || "Universal Indian Bank",
        detectedCompanyName: json.detectedCompanyName || "",
        detectedGstin: json.detectedGstin || "",
        detectedPan: json.detectedPan || "",
        detectedAccountNo: json.detectedAccountNo || "",
        detectedIfsc: json.detectedIfsc || "",
        periodFrom: json.periodFrom || "",
        periodTo: json.periodTo || "",
        openingBalance: json.openingBalance ?? null,
        closingBalance: json.closingBalance ?? null,
        matchedEntity: json.matchedEntity ?? null,
      });

      const predicted = ((json.transactions ?? []) as BankPredictedRow[]).map(toReviewRow);
      setRows(predicted);
      setStep(2);

      // Pre-fill quick-add bank GL form from detected header metadata
      if (json.detectedBank && json.detectedBank !== "Universal Indian Bank") {
        setNewBankName(json.detectedBank);
      }
      if (json.detectedAccountNo) setNewBankAccNo(json.detectedAccountNo);
      if (json.detectedIfsc) setNewBankIfsc(json.detectedIfsc);

      onNotify(
        predicted.length > 0
          ? `Read ${predicted.length} row(s) from ${file.name} (${json.detectedBank || "Bank"}). Please confirm Company & Bank Ledger.`
          : `Read ${file.name}. Confirm Company below — you can add rows manually if needed.`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Bank file upload failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleLoadPendingSuspense() {
    setBusy(true);
    setPostedSummary(null);
    onError(null);
    try {
      const qs = new URLSearchParams({ tenantId, withPredictions: "true" });
      if (effectiveEntityId) qs.set("entityId", effectiveEntityId);
      let res = await fetch(`/api/accounting/bank-import?${qs.toString()}`);
      let json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to load suspense entries");

      // If no pending rows in current entity, retry tenant-wide
      if ((!json.predictedRows || json.predictedRows.length === 0) && effectiveEntityId) {
        const resAll = await fetch(`/api/accounting/bank-import?tenantId=${tenantId}&withPredictions=true`);
        const jsonAll = await resAll.json().catch(() => ({}));
        if (resAll.ok && (jsonAll.predictedRows?.length ?? 0) > 0) {
          res = resAll;
          json = jsonAll;
        }
      }

      const loaded = ((json.predictedRows ?? []) as BankPredictedRow[]).map(toReviewRow);
      if (loaded.length === 0) {
        onError("No pending Suspense bank entries found. Upload a bank statement file above.");
        return;
      }

      const targetEnt = json.entityId || effectiveEntityId;
      setSelectedEntityId(targetEnt);
      setCompanyConfirmed(false);
      if (json.bankModelStats) setModelStats(json.bankModelStats as BankModelStatsUi);
      setMeta({
        fileName: "Pending Bank Suspense Queue",
        format: "SUSPENSE",
        usedOcr: false,
        warning: null,
        detectedBank: "Saved Suspense Entries",
        detectedCompanyName: entities.find((e) => e.id === targetEnt)?.name ?? "",
        detectedGstin: entities.find((e) => e.id === targetEnt)?.gstin ?? "",
        detectedPan: entities.find((e) => e.id === targetEnt)?.pan_number ?? "",
        detectedAccountNo: "",
        detectedIfsc: "",
        periodFrom: "",
        periodTo: "",
        openingBalance: null,
        closingBalance: null,
        matchedEntity: entities.find((e) => e.id === targetEnt)
          ? {
              entityId: targetEnt,
              entityName: entities.find((e) => e.id === targetEnt)!.name,
              companyCode: entities.find((e) => e.id === targetEnt)!.company_code,
              reason: "SINGLE_COMPANY",
              label: "Loaded from pending Suspense A/c — please confirm",
            }
          : null,
      });
      setRows(loaded);
      setStep(2);
      onNotify(`Loaded ${loaded.length} pending Suspense row(s) with predicted ledgers. Confirm company to review.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load suspense queue");
    } finally {
      setBusy(false);
    }
  }

  async function runRePredict(targetEntityId: string, bankAccId: string | null, sourceRows: ReviewRow[]) {
    if (sourceRows.length === 0) return;
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/bank-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "predict",
          tenantId,
          entityId: targetEntityId,
          bankAccountId: bankAccId,
          transactions: sourceRows.map((r) => ({
            id: r.rowKey,
            suspenseId: r.suspenseId ?? undefined,
            date: r.date,
            partyName: r.partyName,
            amount: Number(r.amount) || 0,
            type: r.type,
            narration: r.narration,
            refNo: r.refNo,
            paymentMode: r.paymentMode,
          })),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Prediction failed");
      if (json.bankModelStats) setModelStats(json.bankModelStats as BankModelStatsUi);
      const predicted = ((json.transactions ?? []) as BankPredictedRow[]).map((p) => {
        const prev = sourceRows.find((r) => r.rowKey === p.rowKey);
        const mapped = toReviewRow(p);
        // Preserve manual user edits if they already edited the ledger explicitly
        if (prev?.userEditedLedger && targetEntityId === effectiveEntityId) {
          return {
            ...mapped,
            partyName: prev.partyName,
            targetAccountId: prev.targetAccountId,
            targetAccountName: prev.targetAccountName,
            targetGlCode: prev.targetGlCode,
            createNewLedger: prev.createNewLedger,
            newLedgerGroup: prev.newLedgerGroup,
            newLedgerSubGroup: prev.newLedgerSubGroup,
            confirmed: prev.confirmed,
            userEditedLedger: true,
          };
        }
        return mapped;
      });
      setRows(predicted);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Ledger prediction failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmCompanyAndProceed() {
    if (!effectiveEntityId) {
      onError("Select a company first.");
      return;
    }
    if (!activeBankGl) {
      onError("Select or create a Bank GL Ledger for this company before continuing.");
      return;
    }
    setCompanyConfirmed(true);
    setSelectedBankGlId(activeBankGl.id);
    if (rows.length > 0) {
      await runRePredict(effectiveEntityId, activeBankGl.id, rows);
    }
    setStep(3);
    onNotify(`Company "${activeEntity?.name}" & Bank "${activeBankGl.name}" confirmed. Review & confirm 100% entries below.`);
  }

  async function handleCreateBankLedger() {
    if (!newBankName.trim() || !effectiveEntityId) return;
    setBusy(true);
    onError(null);
    try {
      const label = [
        newBankName.trim(),
        newBankAccNo.trim() ? `A/c *${newBankAccNo.trim().replace(/\D/g, "").slice(-4) || newBankAccNo.trim().slice(-4)}` : "",
        newBankIfsc.trim() ? `IFSC:${newBankIfsc.trim().toUpperCase()}` : "",
      ]
        .filter(Boolean)
        .join(" - ");
      const res = await fetch("/api/accounting/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: effectiveEntityId,
          name: label,
          accountGroup: "ASSET",
          subGroup: "Bank Accounts",
          openingBalance: Number(newBankOpening) || 0,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ? JSON.stringify(json.error) : "Failed to create Bank GL");
      if (json.account?.id) setSelectedBankGlId(json.account.id);
      setShowNewBankForm(false);
      setNewBankName("");
      setNewBankAccNo("");
      setNewBankIfsc("");
      setNewBankOpening("0");
      onNotify(`Created Bank GL Ledger "${label}" ✓`);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Bank ledger creation error");
    } finally {
      setBusy(false);
    }
  }

  function updateRow(rowKey: string, patch: Partial<ReviewRow>) {
    setRows((prev) => prev.map((r) => (r.rowKey === rowKey ? { ...r, ...patch } : r)));
  }

  function selectExistingLedger(rowKey: string, acc: BankAccountOption | CandidateLedgerSuggestion) {
    const id = "accountId" in acc ? acc.accountId : acc.id;
    const name = "accountName" in acc ? acc.accountName : acc.name;
    const glCode = "glCode" in acc ? acc.glCode : acc.gl_code;
    const conf = "confidence" in acc ? acc.confidence : 100;
    const reason = "reason" in acc ? acc.reason : "Selected manually";
    const source = "source" in acc ? acc.source : ("FUZZY_GL" as LedgerPredictionSource);
    updateRow(rowKey, {
      partyName: name,
      targetAccountId: id,
      targetAccountName: name,
      targetGlCode: glCode,
      createNewLedger: false,
      confidence: conf,
      reason,
      source,
      userEditedLedger: true,
    });
    setActivePicker(null);
  }

  function markCreateNewLedger(
    rowKey: string,
    ledgerName: string,
    group: "ASSET" | "LIABILITY" | "REVENUE" | "EXPENSE",
    subGroup: string
  ) {
    updateRow(rowKey, {
      partyName: ledgerName,
      targetAccountId: null,
      targetAccountName: "",
      targetGlCode: "",
      createNewLedger: true,
      newLedgerGroup: group,
      newLedgerSubGroup: subGroup,
      source: "NEW_LEDGER",
      reason: `Will create new GL under ${subGroup}`,
      confidence: 0,
      userEditedLedger: true,
    });
    setActivePicker(null);
  }

  function handleAddManualRow() {
    const key = `manual-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    setRows((prev) => [
      ...prev,
      {
        rowKey: key,
        suspenseId: null,
        date: new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10),
        partyName: "",
        amount: "",
        type: "PAYMENT",
        narration: "",
        refNo: "",
        paymentMode: "Bank Transfer",
        targetAccountId: null,
        targetAccountName: "",
        targetGlCode: "",
        createNewLedger: false,
        newLedgerGroup: "LIABILITY",
        newLedgerSubGroup: "Sundry Creditors",
        confidence: 0,
        reason: "Manual entry — choose ledger & confirm",
        source: "NEW_LEDGER",
        topCandidates: [],
        possibleDuplicate: null,
        confirmed: false,
        userEditedLedger: false,
      },
    ]);
  }

  function removeRow(rowKey: string) {
    setRows((prev) => prev.filter((r) => r.rowKey !== rowKey));
    if (activePicker?.rowKey === rowKey) setActivePicker(null);
  }

  function rowValidationError(r: ReviewRow): string | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) return "Invalid date";
    if (!r.partyName.trim()) return "Enter Party / Ledger name";
    const amt = Number(r.amount);
    if (!Number.isFinite(amt) || amt <= 0) return "Amount must be > 0";
    return null;
  }

  // Live ML Entry-Correction Audit per row (shows exact Errors & Warnings before confirmation)
  const auditByRowKey = useMemo(() => {
    const map = new Map<string, ReturnType<typeof auditBankEntryRow>>();
    for (const r of rows) {
      map.set(
        r.rowKey,
        auditBankEntryRow({
          date: r.date,
          partyName: r.partyName,
          amount: Number(r.amount) || 0,
          type: r.type,
          narration: r.narration,
          refNo: r.refNo,
          periodFrom: meta?.periodFrom,
          periodTo: meta?.periodTo,
          targetAccountId: r.createNewLedger ? null : r.targetAccountId,
          confidence: r.confidence,
          source: r.source,
          topCandidate: r.topCandidates[0]
            ? {
                accountId: r.topCandidates[0].accountId,
                accountName: r.topCandidates[0].accountName,
                confidence: r.topCandidates[0].confidence,
              }
            : null,
          possibleDuplicate: r.possibleDuplicate,
        })
      );
    }
    return map;
  }, [rows, meta]);

  // Totals & confirmation tracking
  const stats = useMemo(() => {
    let totalPayment = 0;
    let totalReceipt = 0;
    let confirmedCount = 0;
    let invalidCount = 0;
    let newLedgerCount = 0;
    let duplicateCount = 0;
    let auditErrorCount = 0;
    let auditWarnCount = 0;
    let issueRowsCount = 0;

    for (const r of rows) {
      const amt = Number(r.amount) || 0;
      if (r.type === "PAYMENT") totalPayment += amt;
      else totalReceipt += amt;
      if (r.confirmed) confirmedCount++;
      if (rowValidationError(r)) invalidCount++;
      if (!r.targetAccountId && r.partyName.trim()) newLedgerCount++;
      if (r.possibleDuplicate) duplicateCount++;
      const a = auditByRowKey.get(r.rowKey);
      if (a) {
        auditErrorCount += a.errorCount;
        auditWarnCount += a.warnCount;
        if (a.errorCount > 0 || a.warnCount > 0) issueRowsCount++;
      }
    }

    const confirmPct = rows.length > 0 ? Math.round((confirmedCount / rows.length) * 100) : 0;
    return {
      totalRows: rows.length,
      totalPayment,
      totalReceipt,
      netFlow: totalReceipt - totalPayment,
      confirmedCount,
      pendingCount: rows.length - confirmedCount,
      confirmPct,
      invalidCount,
      newLedgerCount,
      duplicateCount,
      auditErrorCount,
      auditWarnCount,
      issueRowsCount,
      readyToPost:
        companyConfirmed &&
        Boolean(activeBankGl) &&
        rows.length > 0 &&
        confirmedCount === rows.length &&
        invalidCount === 0,
    };
  }, [rows, companyConfirmed, activeBankGl, auditByRowKey]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((r) => {
      if (filterMode === "PAYMENT" && r.type !== "PAYMENT") return false;
      if (filterMode === "RECEIPT" && r.type !== "RECEIPT") return false;
      if (filterMode === "CONFIRMED" && !r.confirmed) return false;
      if (filterMode === "PENDING" && r.confirmed) return false;
      if (filterMode === "NEW_LEDGER" && r.targetAccountId) return false;
      if (filterMode === "DUPLICATE" && !r.possibleDuplicate) return false;
      if (filterMode === "ISSUES") {
        const a = auditByRowKey.get(r.rowKey);
        if (!a || (a.errorCount === 0 && a.warnCount === 0)) return false;
      }
      if (q) {
        const hay = `${r.date} ${r.partyName} ${r.amount} ${r.type} ${r.narration} ${r.refNo}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, filterMode, searchQuery, auditByRowKey]);

  function handleConfirmAllEntries() {
    let skipped = 0;
    setRows((prev) =>
      prev.map((r) => {
        if (rowValidationError(r)) {
          skipped++;
          return { ...r, confirmed: false };
        }
        return { ...r, confirmed: true };
      })
    );
    if (skipped > 0) {
      onError(`${skipped} row(s) still need Date, Party/Ledger Name, or valid Amount before confirmation.`);
    } else {
      onNotify(`Confirmed 100% (${rows.length}/${rows.length}) entries! Click "Confirm & Post All" to post into books.`);
    }
  }

  function handleUncheckAll() {
    setRows((prev) => prev.map((r) => ({ ...r, confirmed: false })));
  }

  async function handleSaveDraftToSuspense() {
    const validRows = rows.filter((r) => !rowValidationError(r));
    if (validRows.length === 0) {
      onError("Add at least one valid entry (Date, Party, Amount > 0) to save draft.");
      return;
    }
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/accounting/bank-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "stage_suspense",
          tenantId,
          entityId: effectiveEntityId,
          sourceFormat: meta?.format || "CSV_EXCEL",
          entries: validRows.map((r) => ({
            date: r.date,
            partyName: r.partyName.trim(),
            amount: Number(r.amount),
            type: r.type,
            narration: r.narration.trim(),
            refNo: r.refNo.trim(),
          })),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to save draft");
      onNotify(`Saved ${json.stagedCount} entries into Bank Suspense A/c for later confirmation ✓`);
      setPendingSuspenseCount((c) => {
        const next = c + Number(json.stagedCount || 0);
        onOpenPendingSuspenseCountChange?.(next);
        return next;
      });
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save draft");
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkPostAll() {
    if (!stats.readyToPost || !activeBankGl) {
      onError("Confirm Company, Bank Ledger, and 100% of entries with valid details before posting.");
      return;
    }
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/accounting/bank-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bulk_post",
          tenantId,
          entityId: effectiveEntityId,
          bankAccountId: activeBankGl.id,
          sourceFormat: meta?.format || "CSV_EXCEL",
          companyConfirmed: true,
          entries: rows.map((r) => ({
            suspenseId: r.suspenseId ?? null,
            date: r.date,
            partyName: r.partyName.trim(),
            amount: Number(Number(r.amount).toFixed(2)),
            type: r.type,
            narration: r.narration.trim(),
            refNo: r.refNo.trim(),
            paymentMode: r.paymentMode || "Bank Transfer",
            targetAccountId: r.createNewLedger ? null : r.targetAccountId,
            createNewLedger: r.createNewLedger || !r.targetAccountId,
            newLedgerGroup: r.newLedgerGroup,
            newLedgerSubGroup: r.newLedgerSubGroup,
            confirmed: r.confirmed,
          })),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Bulk post failed");

      const postedVoucherIds: string[] = ((json.vouchers ?? []) as Array<{ id: string }>).map((v) => v.id);
      let mappedFile: PostedSummary["mappedFile"] = null;
      if (autoAttachSourceFile && uploadedFile && postedVoucherIds.length > 0) {
        const afd = new FormData();
        afd.set("tenantId", tenantId);
        afd.set("entityId", effectiveEntityId);
        afd.set("mode", "attach_source");
        afd.set("provider", attachProvider);
        afd.set("voucherIds", JSON.stringify(postedVoucherIds));
        afd.set("file", uploadedFile);
        const aRes = await fetch("/api/accounting/bank-import", { method: "POST", body: afd }).catch(() => null);
        if (aRes?.ok) {
          const aJson = await aRes.json().catch(() => null);
          if (aJson?.ok) {
            mappedFile = {
              fileName: aJson.fileName || uploadedFile.name,
              mappedCount: aJson.mappedCount || postedVoucherIds.length,
              sampleViewUrl: aJson.sampleViewUrl || "",
              provider: aJson.provider || attachProvider,
            };
          }
        } else if (aRes) {
          const aErr = await aRes.json().catch(() => ({}));
          onError(
            `Vouchers posted, but source file attach failed: ${
              typeof aErr.error === "string" ? aErr.error : "check storage provider"
            }`
          );
        }
      }

      if (json.modelLearned?.stats) {
        setModelStats(json.modelLearned.stats as BankModelStatsUi);
      }

      setPostedSummary({
        postedCount: json.postedCount,
        createdLedgersCount: json.createdLedgersCount,
        paymentCount: json.paymentCount,
        receiptCount: json.receiptCount,
        totalPaymentAmount: json.totalPaymentAmount,
        totalReceiptAmount: json.totalReceiptAmount,
        modelLearnedCount: json.modelLearned?.learnedEntries ?? 0,
        mappedFile,
        vouchers: json.vouchers ?? [],
      });
      setRows([]);
      setUploadedFile(null);
      onNotify(
        `Posted ${json.postedCount} bank entries (${json.paymentCount} Payment, ${json.receiptCount} Receipt)${
          json.createdLedgersCount > 0 ? ` + created ${json.createdLedgersCount} new ledger(s)` : ""
        }${mappedFile ? ` + mapped "${mappedFile.fileName}" to all ${mappedFile.mappedCount} entries` : ""}${
          json.modelLearned?.learnedEntries ? ` • ML learned +${json.modelLearned.learnedEntries}` : ""
        } ✓`
      );
      await onRefresh();
      // Update pending suspense count
      const sRes = await fetch(`/api/accounting/bank-import?tenantId=${tenantId}`);
      if (sRes.ok) {
        const sJson = await sRes.json().catch(() => ({}));
        const cnt = ((sJson.entries ?? []) as Array<{ status: string }>).filter(
          (e) => e.status === "SUSPENSE"
        ).length;
        setPendingSuspenseCount(cnt);
        onOpenPendingSuspenseCountChange?.(cnt);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to post bank entries");
    } finally {
      setBusy(false);
    }
  }

  async function handleTrainMlFromHistory() {
    if (!effectiveEntityId) return;
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/accounting/bank-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "train_from_history",
          tenantId,
          entityId: effectiveEntityId,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Training failed");
      if (json.bankModelStats) setModelStats(json.bankModelStats as BankModelStatsUi);
      onNotify(
        `Bank ML model trained on ${json.trainedCount} posted voucher(s) for ${activeEntity?.name ?? "company"} (v${json.bankModelStats?.version ?? "?"}) ✓`
      );
      if (rows.length > 0 && companyConfirmed) {
        await runRePredict(effectiveEntityId, activeBankGl?.id ?? null, rows);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "ML training error");
    } finally {
      setBusy(false);
    }
  }

  // Active picker row data
  const activePickerRow = activePicker ? rows.find((r) => r.rowKey === activePicker.rowKey) ?? null : null;
  const activePickerFilteredGls = useMemo(() => {
    if (!activePickerRow) return [];
    const pool = entityAccounts.filter((a) => a.id !== activeBankGl?.id);
    if (!activePickerRow.partyName.trim()) return pool.slice(0, 25);
    return filterAndRankFuzzy(pool, activePickerRow.partyName, (a) => [
      a.name,
      a.tally_original_name,
      a.gl_code,
      a.sub_group,
    ]).slice(0, 25);
  }, [activePickerRow, entityAccounts, activeBankGl]);

  return (
    <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
      {/* Header & 3-Step Bar */}
      <div className="px-5 py-4 border-b border-slate-200 bg-gradient-to-r from-slate-50 via-white to-indigo-50/40">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Landmark className="h-5 w-5 text-[#4c3cce]" />
              Smart Bank Statement Import &amp; 100% Confirmation
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Upload Excel, PDF, CSV, Image, MT940, XML or any file — auto-detects Company &amp; predicts Ledgers, while you confirm 100% of entries.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {modelStats && (
              <span
                title={`Tenant-isolated Bank Statement ML model (${modelStats.entityPartyPatterns} parties, ${modelStats.entityTokenPatterns} keywords learned for this company)`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-[11px] font-bold text-violet-800"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Bank ML v{modelStats.version} · {(modelStats.accuracyScore * 100).toFixed(1)}% ·{" "}
                {modelStats.entityPartyPatterns + modelStats.entityTokenPatterns} patterns
              </span>
            )}
            <button
              type="button"
              disabled={busy || !effectiveEntityId}
              onClick={() => void handleTrainMlFromHistory()}
              className="inline-flex items-center gap-1 rounded-lg border border-violet-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-violet-800 hover:bg-violet-50 disabled:opacity-50"
              title="Train the Bank Statement ML model from this company's posted vouchers"
            >
              <Sparkles className="h-3.5 w-3.5" /> Train ML
            </button>
            <a
              href="/api/accounting/bank-import?template=true"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" /> CSV Template
            </a>
            {pendingSuspenseCount > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleLoadPendingSuspense()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                Review Pending ({pendingSuspenseCount})
              </button>
            )}
          </div>
        </div>

        {/* 3-Step Stepper */}
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
          {[
            { num: 1 as const, label: "1. Upload Bank File", sub: "Excel / PDF / CSV / Any file" },
            { num: 2 as const, label: "2. Confirm Company & Bank", sub: companyConfirmed && activeEntity ? activeEntity.name : "System auto-detects" },
            { num: 3 as const, label: "3. Review & Confirm 100%", sub: rows.length > 0 ? `${stats.confirmedCount}/${stats.totalRows} confirmed (${stats.confirmPct}%)` : "Date · Party · Amount · Type · Narration" },
          ].map((s) => {
            const isActive = step === s.num;
            const isDone =
              (s.num === 1 && meta !== null) ||
              (s.num === 2 && companyConfirmed) ||
              (s.num === 3 && postedSummary !== null);
            const canClick =
              s.num === 1 || (s.num === 2 && meta !== null) || (s.num === 3 && companyConfirmed);
            return (
              <button
                key={s.num}
                type="button"
                disabled={!canClick}
                onClick={() => canClick && setStep(s.num)}
                className={`flex items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition ${
                  isActive
                    ? "border-[#4c3cce] bg-indigo-50/70 ring-1 ring-[#4c3cce]/20"
                    : isDone
                      ? "border-emerald-200 bg-emerald-50/60"
                      : "border-slate-200 bg-white opacity-70"
                } ${canClick ? "cursor-pointer" : "cursor-not-allowed"}`}
              >
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                    isActive
                      ? "bg-[#4c3cce] text-white"
                      : isDone
                        ? "bg-emerald-600 text-white"
                        : "bg-slate-200 text-slate-600"
                  }`}
                >
                  {isDone && !isActive ? <Check className="h-3.5 w-3.5" /> : s.num}
                </span>
                <div className="min-w-0">
                  <div className={`font-bold truncate ${isActive ? "text-[#4c3cce]" : "text-slate-900"}`}>
                    {s.label}
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">{s.sub}</div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="p-5 space-y-5">
        {/* Success Receipt after Bulk Post */}
        {postedSummary && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-emerald-900 font-bold text-sm">
                <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                Posted {postedSummary.postedCount} Confirmed Bank Entries Successfully!
              </div>
              <button
                type="button"
                onClick={() => {
                  setPostedSummary(null);
                  setMeta(null);
                  setCompanyConfirmed(false);
                  setStep(1);
                }}
                className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800"
              >
                Upload Another Statement
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div className="rounded-lg bg-white border border-emerald-200 px-3 py-2">
                <div className="text-slate-500">Payments Posted</div>
                <div className="font-bold text-rose-700">
                  {postedSummary.paymentCount} · ₹{fmtInr(postedSummary.totalPaymentAmount)}
                </div>
              </div>
              <div className="rounded-lg bg-white border border-emerald-200 px-3 py-2">
                <div className="text-slate-500">Receipts Posted</div>
                <div className="font-bold text-emerald-700">
                  {postedSummary.receiptCount} · ₹{fmtInr(postedSummary.totalReceiptAmount)}
                </div>
              </div>
              <div className="rounded-lg bg-white border border-emerald-200 px-3 py-2">
                <div className="text-slate-500">New Ledgers Created</div>
                <div className="font-bold text-indigo-700">{postedSummary.createdLedgersCount}</div>
              </div>
              <div className="rounded-lg bg-white border border-emerald-200 px-3 py-2">
                <div className="text-slate-500">BRS &amp; ML Model</div>
                <div className="font-bold text-emerald-700">
                  Reconciled ✓
                  {postedSummary.modelLearnedCount ? ` · +${postedSummary.modelLearnedCount} learned` : ""}
                </div>
              </div>
            </div>
            {postedSummary.mappedFile && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs text-indigo-950">
                <span>
                  <strong>Source File Saved &amp; Mapped:</strong> {postedSummary.mappedFile.fileName} linked to{" "}
                  <strong>{postedSummary.mappedFile.mappedCount}</strong> voucher(s) on{" "}
                  {postedSummary.mappedFile.provider.replace("_", " ")} ✓
                </span>
                {postedSummary.mappedFile.sampleViewUrl && (
                  <a
                    href={postedSummary.mappedFile.sampleViewUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-lg bg-[#4c3cce] px-3 py-1 text-[11px] font-bold text-white hover:bg-[#3f31b8]"
                  >
                    Open Saved Statement PDF/File
                  </a>
                )}
              </div>
            )}
            <div className="max-h-40 overflow-x-auto overflow-y-auto rounded-lg border border-emerald-200 bg-white">
              <table className="w-full min-w-[520px] text-xs">
                <thead className="bg-emerald-50 text-emerald-900 sticky top-0">
                  <tr>
                    <th className="px-2.5 py-1.5 text-left">Voucher #</th>
                    <th className="px-2.5 py-1.5 text-left">Date</th>
                    <th className="px-2.5 py-1.5 text-left">Type</th>
                    <th className="px-2.5 py-1.5 text-left">Ledger</th>
                    <th className="px-2.5 py-1.5 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {postedSummary.vouchers.slice(0, 50).map((v) => (
                    <tr key={v.id}>
                      <td className="px-2.5 py-1 font-mono font-semibold text-indigo-700">{v.voucherNumber}</td>
                      <td className="px-2.5 py-1 font-mono">{v.date}</td>
                      <td className="px-2.5 py-1">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            v.type === "RECEIPT" ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"
                          }`}
                        >
                          {v.type}
                        </span>
                      </td>
                      <td className="px-2.5 py-1">{v.ledgerName}</td>
                      <td className="px-2.5 py-1 text-right font-mono font-semibold">₹{fmtInr(v.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* STEP 1: Upload Any Bank Statement File */}
        {step === 1 && !postedSummary && (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) void handleFileUpload(f);
            }}
            className={`rounded-2xl border-2 border-dashed p-8 text-center transition ${
              isDragging
                ? "border-[#4c3cce] bg-indigo-50/70"
                : "border-slate-300 bg-slate-50/70 hover:border-indigo-400"
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFileUpload(f);
                e.target.value = "";
              }}
            />
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-100 text-[#4c3cce]">
              <Upload className="h-7 w-7" />
            </div>
            <h3 className="mt-3 text-sm font-bold text-slate-900">
              Drop any Bank Statement file here — Excel, PDF, CSV, Image, MT940, XML, JSON or TXT
            </h3>
            <p className="mt-1 text-xs text-slate-500 max-w-xl mx-auto">
              Supports HDFC, SBI, ICICI, Axis, Kotak, PNB, BOB, Canara, Union, IndusInd, Yes, IDFC, Federal, Indian Bank &amp; 40+ Indian banks.
              System recognizes Company Name, Bank Account &amp; predicts Ledger Name automatically — zero entries posted until you confirm 100%.
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-xl bg-[#4c3cce] px-5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-[#3f31b8] disabled:opacity-50"
              >
                {busy ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {busy ? "Reading & Predicting..." : "Choose Bank Statement File"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setMeta({
                    fileName: "Manual Bank Entry Sheet",
                    format: "MANUAL",
                    usedOcr: false,
                    warning: null,
                    detectedBank: activeBankGl?.name || "Manual Entry",
                    detectedCompanyName: activeEntity?.name || "",
                    detectedGstin: activeEntity?.gstin || "",
                    detectedPan: activeEntity?.pan_number || "",
                    detectedAccountNo: "",
                    detectedIfsc: "",
                    periodFrom: "",
                    periodTo: "",
                    openingBalance: null,
                    closingBalance: null,
                    matchedEntity: activeEntity
                      ? {
                          entityId: activeEntity.id,
                          entityName: activeEntity.name,
                          companyCode: activeEntity.company_code,
                          reason: "SINGLE_COMPANY",
                          label: "Manual entry — confirm company",
                        }
                      : null,
                  });
                  setRows([]);
                  handleAddManualRow();
                  setStep(2);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Plus className="h-4 w-4" /> Start Blank Form
              </button>
            </div>
          </div>
        )}

        {/* STEP 2: System-Recognized Company & Bank Confirmation */}
        {step === 2 && meta && (
          <div className="space-y-4">
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-[11px] font-bold uppercase tracking-wide text-[#4c3cce] flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5" />
                    System Recognition Result ({meta.format}
                    {meta.extractionMethod ? ` · ${meta.extractionMethod}` : ""}
                    {meta.pagesScanned && meta.pagesScanned > 1 ? ` · ${meta.pagesScanned} pages` : ""}
                    {meta.usedOcr ? " · OCR" : ""})
                  </div>
                  <div className="text-sm font-bold text-slate-900">{meta.fileName}</div>
                  <div className="flex flex-wrap gap-2 text-[11px] text-slate-700 pt-1">
                    <span className="rounded-full bg-white border border-indigo-200 px-2.5 py-0.5 font-semibold">
                      Company on file: {meta.detectedCompanyName || "Not printed in header"}
                    </span>
                    <span className="rounded-full bg-white border border-indigo-200 px-2.5 py-0.5 font-semibold">
                      Bank: {meta.detectedBank}
                    </span>
                    {meta.detectedAccountNo && (
                      <span className="rounded-full bg-white border border-indigo-200 px-2.5 py-0.5 font-mono">
                        A/c: {meta.detectedAccountNo}
                      </span>
                    )}
                    {meta.detectedIfsc && (
                      <span className="rounded-full bg-white border border-indigo-200 px-2.5 py-0.5 font-mono">
                        IFSC: {meta.detectedIfsc}
                      </span>
                    )}
                    {meta.detectedGstin && (
                      <span className="rounded-full bg-white border border-emerald-200 px-2.5 py-0.5 font-mono text-emerald-800">
                        GSTIN: {meta.detectedGstin}
                      </span>
                    )}
                    {meta.detectedPan && !meta.detectedGstin && (
                      <span className="rounded-full bg-white border border-emerald-200 px-2.5 py-0.5 font-mono text-emerald-800">
                        PAN: {meta.detectedPan}
                      </span>
                    )}
                    {(meta.periodFrom || meta.periodTo) && (
                      <span className="rounded-full bg-white border border-slate-200 px-2.5 py-0.5 font-mono">
                        Period: {meta.periodFrom ? formatDateDdMmYy(meta.periodFrom) : "?"} to {meta.periodTo ? formatDateDdMmYy(meta.periodTo) : "?"}
                      </span>
                    )}
                    {meta.openingBalance !== null && (
                      <span className="rounded-full bg-white border border-slate-200 px-2.5 py-0.5 font-mono">
                        Op Bal: ₹{fmtInr(meta.openingBalance)}
                      </span>
                    )}
                    {meta.closingBalance !== null && (
                      <span className="rounded-full bg-white border border-slate-200 px-2.5 py-0.5 font-mono">
                        Cl Bal: ₹{fmtInr(meta.closingBalance)}
                      </span>
                    )}
                  </div>
                </div>
                <span className="rounded-lg bg-white border border-indigo-200 px-3 py-1.5 text-xs font-bold text-[#4c3cce]">
                  {rows.length} Transaction(s) Found
                </span>
              </div>

              {meta.matchedEntity && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                  <span>
                    Matched Company: <strong>{meta.matchedEntity.entityName}</strong> ({meta.matchedEntity.label}) — please verify below before continuing.
                  </span>
                </div>
              )}

              {meta.reconciliation && meta.reconciliation.totalRows > 0 && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs flex flex-wrap items-center gap-2 ${
                    meta.reconciliation.balanceVerified
                      ? "border-emerald-300 bg-emerald-50 text-emerald-950"
                      : "border-amber-300 bg-amber-50 text-amber-950"
                  }`}
                >
                  {meta.reconciliation.balanceVerified ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                  )}
                  <span>
                    <strong>
                      {meta.reconciliation.balanceVerified
                        ? "Balance Verified 100% ✓"
                        : "Balance Check Warning"}
                    </strong>{" "}
                    ({meta.reconciliation.verifiedRows}/{meta.reconciliation.totalRows} rows math-verified) · Dr ₹
                    {fmtInr(meta.reconciliation.totalWithdrawals)} · Cr ₹
                    {fmtInr(meta.reconciliation.totalDeposits)}
                    {meta.reconciliation.openingBalance !== null
                      ? ` · Op ₹${fmtInr(meta.reconciliation.openingBalance)}`
                      : ""}
                    {meta.reconciliation.closingBalance !== null
                      ? ` · Cl ₹${fmtInr(meta.reconciliation.closingBalance)}`
                      : ""}
                    {meta.reconciliation.difference !== null && meta.reconciliation.difference > 1
                      ? ` (Diff ₹${fmtInr(meta.reconciliation.difference)})`
                      : ""}
                  </span>
                </div>
              )}

              {meta.warning && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 space-y-2">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                    <span className="break-words">{meta.warning}</span>
                  </div>
                  {meta.format === "PDF" && uploadedFile && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        type="password"
                        value={pdfPassword}
                        onChange={(e) => setPdfPassword(e.target.value)}
                        placeholder="PDF password (if encrypted: PAN / DOB / CustID)"
                        className="rounded border border-amber-300 bg-white px-2.5 py-1 text-xs w-72"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleFileUpload(uploadedFile)}
                        className="rounded bg-amber-700 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                      >
                        Retry Reading PDF
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* User Confirms Company & Bank GL */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 rounded-xl border border-slate-200 bg-white p-4 text-xs">
              <div className="space-y-1.5">
                <label className="font-bold text-slate-800 flex items-center gap-1.5">
                  <Building2 className="h-4 w-4 text-[#4c3cce]" />
                  Confirm Company Name (Required)
                </label>
                <select
                  value={effectiveEntityId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedEntityId(nextId);
                    setSelectedBankGlId("");
                    setCompanyConfirmed(false);
                    setRows((prev) =>
                      prev.map((r) => ({
                        ...r,
                        targetAccountId: null,
                        targetAccountName: "",
                        targetGlCode: "",
                        createNewLedger: false,
                        userEditedLedger: false,
                        confirmed: false,
                      }))
                    );
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-900 focus:border-[#4c3cce] focus:outline-none focus:ring-2 focus:ring-[#4c3cce]/20"
                >
                  {entities.map((ent) => (
                    <option key={ent.id} value={ent.id}>
                      {ent.company_code} — {ent.name}
                      {ent.gstin ? ` (${ent.gstin})` : " (Non-GST)"}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-500">
                  Switching company automatically re-predicts Ledger Names using that company&apos;s own Chart of Accounts, Parties &amp; past vouchers.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="font-bold text-slate-800 flex items-center gap-1.5">
                  <Landmark className="h-4 w-4 text-[#4c3cce]" />
                  Confirm Bank GL Ledger (Against every Payment/Receipt)
                </label>
                <div className="flex gap-2">
                  <select
                    value={activeBankGl?.id ?? ""}
                    onChange={(e) => setSelectedBankGlId(e.target.value)}
                    className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-900 focus:border-[#4c3cce] focus:outline-none focus:ring-2 focus:ring-[#4c3cce]/20"
                  >
                    {bankLedgers.length === 0 && <option value="">No Bank Ledger — click + Bank GL</option>}
                    {bankLedgers.map((b) => {
                      const meta = [
                        b.bank_name || "",
                        b.bank_account_no ? `A/C ${b.bank_account_no}` : "",
                        b.bank_ifsc || "",
                      ].filter(Boolean).join(" • ");
                      return (
                        <option key={b.id} value={b.id}>
                          {b.gl_code} — {b.name}{meta ? ` [${meta}]` : ""}
                        </option>
                      );
                    })}
                  </select>
                  <button
                    type="button"
                    onClick={() => setShowNewBankForm((v) => !v)}
                    className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-2 font-bold text-[#4c3cce] whitespace-nowrap hover:bg-indigo-100"
                  >
                    + Bank GL
                  </button>
                </div>
                <p className="text-[11px] text-slate-500">
                  Payments credit this Bank GL; Receipts debit this Bank GL (double-entry balanced automatically).
                </p>
              </div>

              {showNewBankForm && (
                <div className="md:col-span-2 rounded-xl border border-indigo-200 bg-slate-50 p-3 space-y-2">
                  <div className="font-bold text-slate-900">Create New Bank Ledger under {activeEntity?.name}</div>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                    <input
                      value={newBankName}
                      onChange={(e) => setNewBankName(e.target.value)}
                      placeholder="Bank Name (e.g. HDFC Bank)"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                    />
                    <input
                      value={newBankAccNo}
                      onChange={(e) => setNewBankAccNo(e.target.value)}
                      placeholder="Account Number"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                    />
                    <input
                      value={newBankIfsc}
                      onChange={(e) => setNewBankIfsc(e.target.value.toUpperCase())}
                      placeholder="IFSC Code"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase"
                    />
                    <input
                      type="number"
                      step="0.01"
                      value={newBankOpening}
                      onChange={(e) => setNewBankOpening(e.target.value)}
                      placeholder="Opening Balance ₹"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowNewBankForm(false)}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={busy || !newBankName.trim()}
                      onClick={() => void handleCreateBankLedger()}
                      className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-bold text-white disabled:opacity-50"
                    >
                      Save Bank Ledger
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                ← Upload Different File
              </button>
              <button
                type="button"
                disabled={busy || !effectiveEntityId || !activeBankGl}
                onClick={() => void handleConfirmCompanyAndProceed()}
                className="inline-flex items-center gap-2 rounded-xl bg-[#4c3cce] px-5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-[#3f31b8] disabled:opacity-50"
              >
                {busy ? <RefreshCw className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                Confirm Company &amp; Review Entries →
              </button>
            </div>
          </div>
        )}

        {/* STEP 3: Review, Predict Ledgers & Confirm 100% Entries */}
        {step === 3 && (
          <div className="space-y-4">
            {/* Confirmed Company Banner */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 font-bold text-emerald-800">
                  <Check className="h-3.5 w-3.5" /> Company Confirmed
                </span>
                <span className="font-bold text-slate-900">{activeEntity?.name}</span>
                <span className="text-slate-400">·</span>
                <span className="font-semibold text-indigo-700">Bank: {activeBankGl?.name}</span>
                {meta?.fileName && (
                  <>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-500">{meta.fileName}</span>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => setStep(2)}
                className="text-xs font-semibold text-[#4c3cce] hover:underline"
              >
                Change Company / Bank
              </button>
            </div>

            {/* KPI Strip */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5 text-xs">
              <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5">
                <div className="text-[11px] text-slate-500">Total Entries</div>
                <div className="text-lg font-bold text-slate-900">{stats.totalRows}</div>
              </div>
              <div className="rounded-xl border border-rose-200 bg-rose-50/60 px-3.5 py-2.5">
                <div className="text-[11px] text-rose-700 font-semibold flex items-center gap-1">
                  <ArrowUpRight className="h-3.5 w-3.5" /> Total Payments
                </div>
                <div className="text-base font-bold font-mono text-rose-800">₹{fmtInr(stats.totalPayment)}</div>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 px-3.5 py-2.5">
                <div className="text-[11px] text-emerald-700 font-semibold flex items-center gap-1">
                  <ArrowDownLeft className="h-3.5 w-3.5" /> Total Receipts
                </div>
                <div className="text-base font-bold font-mono text-emerald-800">₹{fmtInr(stats.totalReceipt)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5">
                <div className="text-[11px] text-slate-500">Net Flow</div>
                <div
                  className={`text-base font-bold font-mono ${
                    stats.netFlow >= 0 ? "text-emerald-700" : "text-rose-700"
                  }`}
                >
                  {stats.netFlow >= 0 ? "+" : "-"}₹{fmtInr(Math.abs(stats.netFlow))}
                </div>
              </div>
              <div
                className={`rounded-xl border px-3.5 py-2.5 ${
                  stats.confirmPct === 100 && stats.totalRows > 0
                    ? "border-emerald-300 bg-emerald-50"
                    : "border-indigo-200 bg-indigo-50/60"
                }`}
              >
                <div className="text-[11px] font-semibold text-slate-700 flex items-center justify-between">
                  <span>User Confirmed</span>
                  <span className="font-mono font-bold">{stats.confirmPct}%</span>
                </div>
                <div className="text-base font-bold text-slate-900">
                  {stats.confirmedCount} / {stats.totalRows}
                </div>
                <div className="mt-1 h-1.5 w-full rounded-full bg-slate-200 overflow-hidden">
                  <div
                    className={`h-full transition-all ${
                      stats.confirmPct === 100 && stats.totalRows > 0 ? "bg-emerald-600" : "bg-[#4c3cce]"
                    }`}
                    style={{ width: `${stats.confirmPct}%` }}
                  />
                </div>
              </div>
            </div>

            {/* Filter & Action Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ["ALL", `All (${rows.length})`],
                    ["PAYMENT", `Payment (${rows.filter((r) => r.type === "PAYMENT").length})`],
                    ["RECEIPT", `Receipt (${rows.filter((r) => r.type === "RECEIPT").length})`],
                    ["CONFIRMED", `Confirmed (${stats.confirmedCount})`],
                    ["PENDING", `Pending (${stats.pendingCount})`],
                    ...(stats.newLedgerCount > 0 ? [["NEW_LEDGER", `New GL (${stats.newLedgerCount})`]] : []),
                    ...(stats.duplicateCount > 0 ? [["DUPLICATE", `Already Entered (${stats.duplicateCount})`]] : []),
                    ...(stats.issueRowsCount > 0 ? [["ISSUES", `Errors / Warnings (${stats.issueRowsCount})`]] : []),
                  ] as Array<[typeof filterMode, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFilterMode(key)}
                    className={`rounded-full px-3 py-1 font-semibold border transition ${
                      filterMode === key
                        ? key === "DUPLICATE"
                          ? "border-rose-600 bg-rose-600 text-white"
                          : "border-[#4c3cce] bg-[#4c3cce] text-white"
                        : key === "DUPLICATE"
                          ? "border-rose-400 bg-rose-50 text-rose-800 hover:bg-rose-100"
                          : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter party / narration..."
                    className="rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs w-48 focus:border-[#4c3cce] focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  disabled={busy || rows.length === 0}
                  onClick={() => void runRePredict(effectiveEntityId, activeBankGl?.id ?? null, rows)}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 font-semibold text-[#4c3cce] hover:bg-indigo-100 disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" /> Re-Predict Ledgers
                </button>
                <button
                  type="button"
                  onClick={handleAddManualRow}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Row
                </button>
                <button
                  type="button"
                  disabled={busy || rows.length === 0}
                  onClick={() => void handleSaveDraftToSuspense()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" /> Save Draft
                </button>
              </div>
            </div>

            {/* Red Overlapping Period / Duplicate Alert Banner */}
            {stats.duplicateCount > 0 && (() => {
              const dupDates = rows
                .filter((r) => r.possibleDuplicate && /^\d{4}-\d{2}-\d{2}$/.test(r.date))
                .map((r) => r.date)
                .sort();
              const periodText = dupDates.length > 0 ? `${dupDates[0]} → ${dupDates[dupDates.length - 1]}` : "this period";
              return (
                <div
                  role="alert"
                  className="rounded-xl border-2 border-rose-500 bg-rose-50 px-4 py-3 text-xs text-rose-950 flex flex-wrap items-center justify-between gap-2 shadow-sm"
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-extrabold text-rose-900">
                        ERROR — Overlapping Period: {stats.duplicateCount} transaction(s) already entered! ({periodText})
                      </div>
                      <div className="text-[11px] text-rose-800">
                        Is period ke ye transactions pehle se books mein maujood hain — sabhi ko <strong>RED</strong> mein highlight kar diya gaya hai. Duplicate posting se bachne ke liye inhein remove karein.
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setFilterMode("DUPLICATE")}
                      className="rounded-lg border border-rose-400 bg-white px-3 py-1.5 text-[11px] font-bold text-rose-800 hover:bg-rose-100"
                    >
                      Show Only Red Duplicates ({stats.duplicateCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRows((prev) => prev.filter((r) => !r.possibleDuplicate));
                        setFilterMode("ALL");
                      }}
                      className="rounded-lg bg-rose-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-rose-700"
                    >
                      Remove All Duplicates
                    </button>
                  </div>
                </div>
              );
            })()}

            {/* Editable Transaction Table: Date | Party Name (Predicted Ledger) | Amount | Type (Payment/Receipt) | Narration | Confirm */}
            <div className="rounded-xl border border-slate-200 overflow-x-auto bg-white">
              <table className="w-full min-w-[980px] text-xs border-collapse">
                <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                  <tr>
                    <th className="px-2.5 py-2.5 text-center w-12">
                      <input
                        type="checkbox"
                        title="Confirm / Unconfirm all entries"
                        checked={rows.length > 0 && stats.confirmedCount === rows.length}
                        onChange={(e) => (e.target.checked ? handleConfirmAllEntries() : handleUncheckAll())}
                        className="h-4 w-4 accent-[#4c3cce] cursor-pointer"
                      />
                    </th>
                    <th className="px-2 py-2.5 text-left w-32 font-bold">Date</th>
                    <th className="px-2 py-2.5 text-left min-w-[230px] font-bold">
                      Party Name / Predicted Ledger
                    </th>
                    <th className="px-2 py-2.5 text-right w-32 font-bold">Amount (₹)</th>
                    <th className="px-2 py-2.5 text-center w-36 font-bold">Type</th>
                    <th className="px-2 py-2.5 text-left min-w-[300px] w-[30%] font-bold">Narration</th>
                    <th className="px-2 py-2.5 text-center w-10"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredRows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                        No entries match this filter. Click <strong>+ Add Row</strong> or upload a file to add entries.
                      </td>
                    </tr>
                  )}
                  {filteredRows.map((row) => {
                    const err = rowValidationError(row);
                    const isMatched = Boolean(row.targetAccountId) && !row.createNewLedger;
                    return (
                      <tr
                        key={row.rowKey}
                        className={`align-top transition ${
                          row.possibleDuplicate
                            ? "bg-rose-100/85 border-l-4 border-l-rose-600 ring-1 ring-inset ring-rose-300"
                            : row.confirmed
                              ? "bg-emerald-50/35"
                              : err
                                ? "bg-amber-50/35"
                                : "hover:bg-slate-50/70"
                        }`}
                      >
                        {/* Confirm Checkbox */}
                        <td className="px-2.5 py-2.5 text-center">
                          <input
                            type="checkbox"
                            checked={row.confirmed}
                            title={err ? `Fix before confirming: ${err}` : "Click to confirm this entry"}
                            onChange={(e) => {
                              if (e.target.checked && err) {
                                onError(`Cannot confirm row yet: ${err}`);
                                return;
                              }
                              updateRow(row.rowKey, { confirmed: e.target.checked });
                            }}
                            className="h-4 w-4 accent-emerald-600 cursor-pointer mt-1.5"
                          />
                        </td>

                        {/* Date */}
                        <td className="px-2 py-2">
                          <input
                            type="date"
                            value={row.date}
                            onChange={(e) => updateRow(row.rowKey, { date: e.target.value, confirmed: false })}
                            className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs focus:border-[#4c3cce] focus:outline-none"
                          />
                        </td>

                        {/* Party Name / Predicted Ledger with floating fuzzy picker (full auto-wrap, never truncated) */}
                        <td className="px-2 py-2 space-y-1">
                          <div className="relative" data-bank-ledger-picker>
                            <AutoWrapTextarea
                              minRows={2}
                              value={row.partyName}
                              onFocus={(el) => openPickerForInput(row.rowKey, el)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  setActivePicker(null);
                                }
                              }}
                              onChange={(val, el) => {
                                const cleaned = val.replace(/\r?\n/g, " ");
                                const exact = entityAccounts.find(
                                  (a) =>
                                    a.id !== activeBankGl?.id &&
                                    a.name.trim().toLowerCase() === cleaned.trim().toLowerCase()
                                );
                                updateRow(row.rowKey, {
                                  partyName: cleaned,
                                  targetAccountId: exact ? exact.id : null,
                                  targetAccountName: exact ? exact.name : "",
                                  targetGlCode: exact ? exact.gl_code : "",
                                  createNewLedger: !exact && Boolean(cleaned.trim()),
                                  source: exact ? "FUZZY_GL" : "NEW_LEDGER",
                                  confirmed: false,
                                  userEditedLedger: true,
                                });
                                openPickerForInput(row.rowKey, el);
                              }}
                              placeholder="Type / pick Party or GL Ledger..."
                              className={`w-full min-h-[46px] rounded-lg border bg-white pl-2.5 pr-7 py-1.5 text-xs font-semibold focus:outline-none focus:ring-2 ${
                                isMatched
                                  ? "border-emerald-300 focus:border-emerald-500 focus:ring-emerald-200"
                                  : row.partyName.trim()
                                    ? "border-indigo-300 focus:border-[#4c3cce] focus:ring-indigo-200"
                                    : "border-amber-300 focus:border-amber-500 focus:ring-amber-200"
                              }`}
                            />
                            <button
                              type="button"
                              tabIndex={-1}
                              onClick={(e) => {
                                const input = e.currentTarget.previousElementSibling as HTMLElement | null;
                                if (input) openPickerForInput(row.rowKey, input);
                              }}
                              className="absolute right-1.5 top-2 text-slate-400 hover:text-slate-700"
                            >
                              <ChevronDown className="h-4 w-4" />
                            </button>
                          </div>

                          {/* Prediction badge + optional New Ledger Group selector */}
                          <div className="flex flex-wrap items-center gap-1 text-[10px]">
                            {isMatched ? (
                              <span
                                title={row.reason}
                                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-semibold ${
                                  row.source === "ML_MODEL"
                                    ? "bg-violet-100 text-violet-800"
                                    : "bg-emerald-100 text-emerald-800"
                                }`}
                              >
                                <Sparkles className="h-2.5 w-2.5" />
                                {row.confidence > 0 ? `${row.confidence}% · ` : ""}
                                {sourceLabel(row.source)}
                                {row.targetGlCode ? ` (${row.targetGlCode})` : ""}
                              </span>
                            ) : row.partyName.trim() ? (
                              <div className="flex flex-wrap items-center gap-1">
                                <span className="rounded bg-indigo-100 px-1.5 py-0.5 font-semibold text-indigo-800">
                                  + New GL:
                                </span>
                                <select
                                  value={`${row.newLedgerGroup}|${row.newLedgerSubGroup}`}
                                  onChange={(e) => {
                                    const [g, sg] = e.target.value.split("|");
                                    updateRow(row.rowKey, {
                                      newLedgerGroup: g as ReviewRow["newLedgerGroup"],
                                      newLedgerSubGroup: sg,
                                      confirmed: false,
                                    });
                                  }}
                                  className="rounded border border-indigo-200 bg-indigo-50/70 px-1 py-0.5 text-[10px] font-semibold text-indigo-900"
                                >
                                  {NEW_LEDGER_GROUPS.map((ng) => (
                                    <option key={ng.subGroup} value={`${ng.group}|${ng.subGroup}`}>
                                      {ng.label}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            ) : (
                              <span className="text-amber-700 font-semibold">Pick or type ledger name</span>
                            )}
                          </div>
                        </td>

                        {/* Amount */}
                        <td className="px-2 py-2">
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={row.amount}
                            onChange={(e) => updateRow(row.rowKey, { amount: e.target.value, confirmed: false })}
                            placeholder="0.00"
                            className={`w-full rounded-lg border bg-white px-2.5 py-1.5 text-right font-mono text-xs font-bold focus:border-[#4c3cce] focus:outline-none ${
                              row.type === "RECEIPT"
                                ? "border-emerald-300 text-emerald-800"
                                : "border-rose-300 text-rose-800"
                            }`}
                          />
                        </td>

                        {/* Type Toggle: Payment | Receipt */}
                        <td className="px-2 py-2">
                          <div className="grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-[11px] font-bold">
                            <button
                              type="button"
                              onClick={() =>
                                updateRow(row.rowKey, {
                                  type: "PAYMENT",
                                  newLedgerGroup: row.createNewLedger && row.newLedgerSubGroup === "Sundry Debtors" ? "LIABILITY" : row.newLedgerGroup,
                                  newLedgerSubGroup: row.createNewLedger && row.newLedgerSubGroup === "Sundry Debtors" ? "Sundry Creditors" : row.newLedgerSubGroup,
                                  confirmed: false,
                                })
                              }
                              className={`rounded-md py-1 transition ${
                                row.type === "PAYMENT"
                                  ? "bg-rose-600 text-white shadow-sm"
                                  : "text-slate-600 hover:text-slate-900"
                              }`}
                            >
                              Payment
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateRow(row.rowKey, {
                                  type: "RECEIPT",
                                  newLedgerGroup: row.createNewLedger && row.newLedgerSubGroup === "Sundry Creditors" ? "ASSET" : row.newLedgerGroup,
                                  newLedgerSubGroup: row.createNewLedger && row.newLedgerSubGroup === "Sundry Creditors" ? "Sundry Debtors" : row.newLedgerSubGroup,
                                  confirmed: false,
                                })
                              }
                              className={`rounded-md py-1 transition ${
                                row.type === "RECEIPT"
                                  ? "bg-emerald-600 text-white shadow-sm"
                                  : "text-slate-600 hover:text-slate-900"
                              }`}
                            >
                              Receipt
                            </button>
                          </div>
                        </td>

                        {/* Narration (full auto-wrap multi-line, zero hidden text) */}
                        <td className="px-2 py-2 space-y-1">
                          <AutoWrapTextarea
                            minRows={2}
                            value={row.narration}
                            onChange={(val) => updateRow(row.rowKey, { narration: val, confirmed: false })}
                            placeholder="Narration / remarks..."
                            className="w-full min-h-[46px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-[#4c3cce] focus:outline-none"
                          />
                          <div className="flex flex-wrap gap-1 text-[10px]">
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-600">
                              {row.paymentMode}
                            </span>
                            {row.refNo && (
                              <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-indigo-700 break-all [overflow-wrap:anywhere] max-w-full">
                                Ref: {row.refNo}
                              </span>
                            )}
                            {row.possibleDuplicate && (
                              <span
                                title={`Already entered: ${row.possibleDuplicate.voucherType} ${row.possibleDuplicate.voucherNumber} (${formatDateDdMmYy(row.possibleDuplicate.postingDate)}) ₹${fmtInr(row.possibleDuplicate.amount)}`}
                                className="inline-flex items-center gap-1 rounded border border-rose-600 bg-rose-600 px-2 py-0.5 font-extrabold text-white"
                              >
                                <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                                ALREADY ENTERED: {row.possibleDuplicate.voucherNumber} ({formatDateDdMmYy(row.possibleDuplicate.postingDate)})
                              </span>
                            )}
                            {(auditByRowKey.get(row.rowKey)?.issues ?? [])
                              .filter((iss) => iss.code !== "POSSIBLE_DUPLICATE" && iss.code !== "NEW_OR_UNMATCHED_LEDGER")
                              .map((iss) => (
                                <span
                                  key={iss.code}
                                  title={iss.suggestion || iss.message}
                                  className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-semibold break-words max-w-full ${
                                    iss.severity === "ERROR"
                                      ? "bg-rose-100 text-rose-800 border border-rose-200"
                                      : iss.severity === "WARN"
                                        ? "bg-amber-100 text-amber-900 border border-amber-200"
                                        : "bg-sky-50 text-sky-800 border border-sky-200"
                                  }`}
                                >
                                  {iss.severity !== "INFO" && <AlertTriangle className="h-2.5 w-2.5 shrink-0" />}
                                  {iss.message}
                                </span>
                              ))}
                          </div>
                        </td>

                        {/* Remove */}
                        <td className="px-2 py-2 text-center">
                          <button
                            type="button"
                            onClick={() => removeRow(row.rowKey)}
                            title="Remove this row"
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Sticky 100% Confirmation Footer */}
            <div className="sticky bottom-2 z-20 rounded-xl border border-slate-300 bg-white/95 backdrop-blur px-4 py-3 shadow-lg space-y-2.5">
              {/* Source PDF / Statement Auto-Save & Map Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2 text-[11px]">
                <label className="inline-flex items-center gap-2 font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoAttachSourceFile}
                    onChange={(e) => setAutoAttachSourceFile(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#4c3cce]"
                  />
                  <span>
                    Save &amp; Map source file to all posted entries:
                    <strong className="ml-1 text-[#4c3cce]">
                      {uploadedFile ? uploadedFile.name : "No file attached yet"}
                    </strong>
                  </span>
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="cursor-pointer rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-semibold text-[#4c3cce] hover:bg-indigo-100">
                    {uploadedFile ? "Change PDF/File" : "+ Attach PDF/File"}
                    <input
                      type="file"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) {
                          setUploadedFile(f);
                          setAutoAttachSourceFile(true);
                        }
                        e.currentTarget.value = "";
                      }}
                    />
                  </label>
                  <select
                    value={attachProvider}
                    onChange={(e) =>
                      setAttachProvider(e.target.value as typeof attachProvider)
                    }
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 font-semibold text-slate-700"
                    title="Storage destination for source bank statement file"
                  >
                    <option value="VPS_SERVER">Save on VPS Server</option>
                    <option value="GOOGLE_DRIVE">Google Drive</option>
                    <option value="ONEDRIVE">OneDrive</option>
                    <option value="DROPBOX">Dropbox</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs space-y-0.5">
                <div className="font-bold text-slate-900">
                  {stats.readyToPost
                    ? `All ${stats.totalRows} entries 100% confirmed — Ready to post ${rows.filter((r) => r.type === "PAYMENT").length} Payment & ${rows.filter((r) => r.type === "RECEIPT").length} Receipt vouchers!`
                    : `Confirmed ${stats.confirmedCount} of ${stats.totalRows} entries (${stats.confirmPct}%)`}
                </div>
                <div className="text-[11px] text-slate-600">
                  {stats.totalRows === 0
                    ? "Add or upload bank entries to continue."
                    : stats.invalidCount > 0
                      ? `${stats.invalidCount} row(s) missing valid Date, Party/Ledger Name, or Amount.`
                      : stats.pendingCount > 0
                        ? `Check every row or click "Confirm All Entries" so 100% are confirmed before posting.`
                        : `Bank GL: ${activeBankGl?.name} · New GLs to auto-create: ${stats.newLedgerCount}`}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {stats.confirmedCount > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleUncheckAll}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Uncheck All
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || rows.length === 0 || stats.confirmedCount === rows.length}
                  onClick={handleConfirmAllEntries}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-40"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Confirm All Entries ({stats.totalRows})
                </button>
                <button
                  type="button"
                  disabled={busy || !stats.readyToPost}
                  onClick={() => void handleBulkPostAll()}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#4c3cce] px-5 py-2 text-xs font-bold text-white shadow-sm hover:bg-[#3f31b8] disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {busy ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                  {busy ? "Posting Entries..." : `Post All Confirmed (${stats.confirmedCount}/${stats.totalRows})`}
                </button>
              </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Fixed-Position Floating Ledger Picker (never clipped by table scroll) */}
      {activePicker && activePickerRow && (
        <div
          data-bank-ledger-picker
          style={{
            position: "fixed",
            left: `${activePicker.left}px`,
            width: `${activePicker.width}px`,
            ...(activePicker.openUp
              ? { bottom: `${window.innerHeight - activePicker.top}px` }
              : { top: `${activePicker.top}px` }),
          }}
          className="z-[90] max-h-72 overflow-y-auto rounded-xl border border-slate-300 bg-white shadow-2xl text-xs"
        >
          {activePickerRow.topCandidates.length > 0 && (
            <div className="border-b border-slate-100 p-1.5 bg-indigo-50/50">
              <div className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#4c3cce] flex items-center gap-1">
                <Sparkles className="h-3 w-3" /> Predicted Ledgers
              </div>
              {activePickerRow.topCandidates.map((cand) => (
                <button
                  key={`cand-${cand.accountId}`}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectExistingLedger(activePickerRow.rowKey, cand);
                  }}
                  className="w-full rounded-lg px-2 py-1.5 text-left hover:bg-indigo-100/70 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 truncate">{cand.accountName}</div>
                    <div className="text-[10px] text-slate-500 truncate">{cand.reason}</div>
                  </div>
                  <span className="shrink-0 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                    {cand.confidence}%
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="p-1.5">
            <div className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-500">
              Existing Company Ledgers ({activePickerFilteredGls.length})
            </div>
            {activePickerFilteredGls.map((acc) => (
              <button
                key={`gl-${acc.id}`}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  selectExistingLedger(activePickerRow.rowKey, acc);
                }}
                className="w-full rounded-lg px-2 py-1.5 text-left hover:bg-slate-100 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-slate-800 truncate">{acc.name}</div>
                  <div className="text-[10px] text-slate-500 truncate">{acc.sub_group || acc.account_group}</div>
                </div>
                <span className="shrink-0 font-mono text-[10px] text-slate-400">{acc.gl_code}</span>
              </button>
            ))}
            {activePickerRow.partyName.trim().length >= 2 && (
              <div className="mt-1 border-t border-slate-100 pt-1.5 px-1 space-y-1">
                <div className="text-[10px] font-bold text-indigo-700 px-1">
                  + Create New Ledger &ldquo;{activePickerRow.partyName.trim()}&rdquo;
                </div>
                <div className="grid grid-cols-2 gap-1">
                  {NEW_LEDGER_GROUPS.slice(0, 4).map((ng) => (
                    <button
                      key={`new-${ng.subGroup}`}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        markCreateNewLedger(
                          activePickerRow.rowKey,
                          activePickerRow.partyName.trim(),
                          ng.group,
                          ng.subGroup
                        );
                      }}
                      className="rounded border border-indigo-200 bg-indigo-50 px-2 py-1 text-[10px] font-semibold text-indigo-900 hover:bg-indigo-100 text-left truncate"
                    >
                      {ng.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
