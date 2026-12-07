"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { SealedLiveQuery } from "@neon/realtime/client";
import {
  AlertTriangle,
  Bell,
  Bot,
  Building2,
  CheckCircle2,
  Cloud,
  Database,
  Factory,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Landmark,
  Layers,
  LogOut,
  Package,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Sparkles,
  Upload,
  Users,
} from "lucide-react";
import type {
  CloudStorageConnection,
  CostCenter,
  Entity,
  GlAccount,
  InventoryItem,
  InventoryMovement,
  JournalLine,
  ManufacturingBom,
  ManufacturingOrder,
  PartyProfile,
  PayrollRun,
  TdsChallan,
  Tenant,
  TenantMember,
  Voucher,
  VoucherAttachment,
} from "@/db/schema";
import { authClient } from "@/lib/auth/client";
import { parseEntityFeatures } from "@/lib/features";
import { AdminControlPanel } from "./AdminControlPanel";
import { LiveVouchersFeed } from "./LiveVouchersFeed";
import { SalesInvoiceStudio } from "./SalesInvoiceStudio";
import {
  BankSuspenseAndVerifierPanel,
  BranchComparisonPanel,
  BusinessChartsPanel,
  EntityModulesConfigCard,
  ExceptionsPanel,
  GspEwayConsole,
  Gstr9CompliancePanel,
  InventoryPanel,
  ManufacturingPanel,
  MlOrchestratorPanel,
  PartiesAgingPanel,
  TdsFvuPanel,
  type AgingData,
  type BranchStatement,
  type ExceptionsData,
  type GstComplianceData,
} from "./SapEnterprisePanels";

type TabId =
  | "dashboard"
  | "vouchers"
  | "entities"
  | "manufacturing"
  | "inventory"
  | "parties"
  | "exceptions"
  | "gst"
  | "statutory"
  | "byos"
  | "ml"
  | "ai"
  | "admin";

interface WorkspacePayload {
  user: { id: string; email?: string | null; name?: string | null };
  tenants: Tenant[];
  activeTenant: Tenant | null;
  access?: {
    role: string;
    permissions: {
      entityId: string | null;
      canCreate: boolean;
      canPost: boolean;
      canDelete: boolean;
      canViewConsolidated: boolean;
    };
  };
  workspace: {
    entities: Entity[];
    members: TenantMember[];
    chartOfAccounts: GlAccount[];
    costCenters: CostCenter[];
    vouchers: Voucher[];
    journalLines: JournalLine[];
    attachments: VoucherAttachment[];
    tdsChallans: TdsChallan[];
    payrollRuns: PayrollRun[];
    inventoryItems?: InventoryItem[];
    inventoryMovements?: InventoryMovement[];
    partyProfiles?: PartyProfile[];
    manufacturingBoms?: ManufacturingBom[];
    manufacturingOrders?: ManufacturingOrder[];
  } | null;
  financials: {
    trialBalance: Array<{
      accountId: string;
      entityId: string | null;
      glCode: string;
      name: string;
      accountGroup: string;
      subGroup: string;
      totalDebit: number;
      totalCredit: number;
      netBalance: number;
    }>;
    manufacturingAccount?: {
      rawMaterialConsumed: number;
      jobWorkAndConversion: number;
      costOfProduction: number;
    };
    tradingAccount?: {
      salesRevenue: number;
      directPurchases: number;
      costOfProduction: number;
      closingStock: number;
      grossProfit: number;
    };
    pnl: { revenue: number; expenses: number; operatingExpenses?: number; netProfit: number };
    balanceSheet: { assets: number; liabilitiesAndEquity: number };
    cashFlow?: {
      operatingCashFlow: number;
      investingCashFlow: number;
      financingCashFlow: number;
      netCashClosing: number;
    };
    branchStatements?: BranchStatement[];
    aging?: AgingData;
    inventorySummary?: { totalSkus: number; totalValuation: number; lowStockCount: number };
    exceptions?: ExceptionsData;
    gstCompliance?: GstComplianceData;
    totals: { totalDebit: number; totalCredit: number };
  } | null;
}

interface Props {
  initialData: WorkspacePayload;
  initialSealedVouchers: SealedLiveQuery<Voucher> | null;
}

export function SapErpApp({ initialData, initialSealedVouchers }: Props) {
  const [data, setData] = useState<WorkspacePayload>(initialData);
  const [sealedVouchers, setSealedVouchers] = useState<SealedLiveQuery<Voucher> | null>(
    initialSealedVouchers
  );
  const [activeTab, setActiveTab] = useState<TabId>("dashboard");
  const [selectedEntityId, setSelectedEntityId] = useState<string>("ALL");
  const [selectedVoucher, setSelectedVoucher] = useState<Voucher | null>(
    initialData.workspace?.vouchers[0] ?? null
  );
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Tenant onboarding form
  const [orgName, setOrgName] = useState("");
  const [orgCode, setOrgCode] = useState("1000");
  const [orgPan, setOrgPan] = useState("");
  const [firstBranchName, setFirstBranchName] = useState("Mumbai HQ");
  const [firstBranchGst, setFirstBranchGst] = useState(false);
  const [firstGstin, setFirstGstin] = useState("");

  // New Company / Branch form
  const [newCoCode, setNewCoCode] = useState("IN02");
  const [newCoName, setNewCoName] = useState("");
  const [newBranchName, setNewBranchName] = useState("Delhi Branch");
  const [newIsGst, setNewIsGst] = useState(false);
  const [newGstin, setNewGstin] = useState("");
  const [newTan, setNewTan] = useState("");

  // RBAC member assignment
  const [memberEmail, setMemberEmail] = useState("");
  const [memberRole, setMemberRole] = useState<"BRANCH_MANAGER" | "DATA_ENTRY" | "AUDITOR">(
    "DATA_ENTRY"
  );
  const [memberEntityId, setMemberEntityId] = useState<string>("");
  const [memberCanDelete, setMemberCanDelete] = useState(false);

  // Voucher Entry (FB50)
  const [voucherType, setVoucherType] = useState<
    "SALES" | "PURCHASE" | "BANK" | "JOURNAL" | "EXPENSE" | "INTER_BRANCH" | "PAYROLL" | "MANUFACTURING"
  >("SALES");
  const [gstDocType, setGstDocType] = useState<
    "TAX_INVOICE" | "BILL_OF_SUPPLY" | "DELIVERY_CHALLAN" | "SELF_INVOICE"
  >("TAX_INVOICE");
  const [voucherEntityId, setVoucherEntityId] = useState<string>(
    initialData.workspace?.entities[0]?.id ?? ""
  );
  const [counterpartyEntityId, setCounterpartyEntityId] = useState<string>("");
  const [postingDate, setPostingDate] = useState<string>("2026-12-06");
  const [partyName, setPartyName] = useState("");
  const [partyGstin, setPartyGstin] = useState("");
  const [partyPan, setPartyPan] = useState("");
  const [taxableAmount, setTaxableAmount] = useState("10000");
  const [gstRate, setGstRate] = useState("18");
  const [tdsRate, setTdsRate] = useState("0");
  const [tdsSection, setTdsSection] = useState("194J");
  const [generateEwayBill, setGenerateEwayBill] = useState(false);
  const [narration, setNarration] = useState("");
  const [showItemDescription, setShowItemDescription] = useState(true);
  const [itemDescription, setItemDescription] = useState("");
  const [lineHsnCode, setLineHsnCode] = useState("8471");
  const [isRcmLine, setIsRcmLine] = useState(false);
  const [paymentTermsDays, setPaymentTermsDays] = useState("30");
  const [mlSuggestion, setMlSuggestion] = useState<Record<string, unknown> | null>(null);
  const [enableTdsFlag, setEnableTdsFlag] = useState(false);
  const [enableTcsFlag, setEnableTcsFlag] = useState(false);
  const [debitAccountId, setDebitAccountId] = useState("");
  const [creditAccountId, setCreditAccountId] = useState("");
  const [alteringVoucher, setAlteringVoucher] = useState<Voucher | null>(null);
  const [payrollEmpName, setPayrollEmpName] = useState("");
  const [payrollUan, setPayrollUan] = useState("");

  // BYOS Attachments & Cloud Connections
  const [byosProviders, setByosProviders] = useState<
    Array<{
      provider: "GOOGLE_DRIVE" | "ONEDRIVE" | "DROPBOX";
      label: string;
      oauthConfigured: boolean;
      connection: Partial<CloudStorageConnection> | null;
    }>
  >([]);
  const [shareDocName, setShareDocName] = useState("");
  const [shareDocUrl, setShareDocUrl] = useState("");
  const [shareDocProvider, setShareDocProvider] = useState<
    "GOOGLE_DRIVE" | "ONEDRIVE" | "DROPBOX" | "SHARE_URL"
  >("GOOGLE_DRIVE");
  const [uploadFiles, setUploadFiles] = useState<FileList | null>(null);

  // GSTIN lookup, Neon Functions, Neon Object Storage, AI Gateway
  const [gstLookupInput, setGstLookupInput] = useState("");
  const [gstLookupResult, setGstLookupResult] = useState<Record<string, unknown> | null>(null);
  const [fnResult, setFnResult] = useState<Record<string, unknown> | null>(null);
  const [s3Objects, setS3Objects] = useState<
    Array<{ key: string; size: number; lastModified: string | null }>
  >([]);
  const [lastS3Url, setLastS3Url] = useState<string | null>(null);
  const [aiModelsInfo, setAiModelsInfo] = useState<{
    enabledCount: number;
    totalModels: number;
    billingWarning?: string;
    recoveryUrl?: string;
  } | null>(null);
  const [aiPrompt, setAiPrompt] = useState(
    "Suggest SAP GL double-entry for Rs 50,000 IT consulting invoice with 18% GST and 10% TDS 194J."
  );
  const [aiAnswer, setAiAnswer] = useState<string | null>(null);

  const entities = useMemo(() => data.workspace?.entities ?? [], [data.workspace]);
  const currentVoucherEntity = useMemo(
    () => entities.find((e) => e.id === voucherEntityId) ?? entities[0] ?? null,
    [entities, voucherEntityId]
  );
  const entityAccounts = useMemo(() => {
    const all = data.workspace?.chartOfAccounts ?? [];
    if (!currentVoucherEntity) return all;
    return all.filter((a) => a.entity_id === currentVoucherEntity.id);
  }, [data.workspace, currentVoucherEntity]);

  useEffect(() => {
    if (entities.length > 0 && !entities.some((e) => e.id === voucherEntityId)) {
      setVoucherEntityId(entities[0].id);
    }
  }, [entities, voucherEntityId]);

  useEffect(() => {
    if (entityAccounts.length >= 2) {
      if (!entityAccounts.some((a) => a.id === debitAccountId)) {
        const defaultDr =
          entityAccounts.find((a) => a.gl_code === "110100") ?? entityAccounts[0];
        setDebitAccountId(defaultDr.id);
      }
      if (!entityAccounts.some((a) => a.id === creditAccountId)) {
        const defaultCr =
          entityAccounts.find((a) => a.gl_code === "400100") ?? entityAccounts[1];
        setCreditAccountId(defaultCr.id);
      }
    }
  }, [entityAccounts, debitAccountId, creditAccountId]);

  const reloadWorkspace = useCallback(
    async (tenantId?: string, entityFilter?: string) => {
      const tId = tenantId ?? data.activeTenant?.id;
      const eId = entityFilter ?? selectedEntityId;
      const params = new URLSearchParams();
      if (tId) params.set("tenantId", tId);
      if (eId && eId !== "ALL") params.set("entityId", eId);

      const res = await fetch(`/api/accounting/bootstrap?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const next = (await res.json()) as WorkspacePayload;
      setData(next);

      if (next.activeTenant) {
        const [liveRes, byosRes, s3Res] = await Promise.all([
          fetch("/api/accounting/live", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tenantId: next.activeTenant.id }),
          }),
          fetch(`/api/byos/connections?tenantId=${next.activeTenant.id}`),
          fetch(`/api/accounting/storage?tenantId=${next.activeTenant.id}`),
        ]);
        if (liveRes.ok) {
          setSealedVouchers(await liveRes.json());
        }
        if (byosRes.ok) {
          const b = await byosRes.json();
          setByosProviders(b.providers ?? []);
        }
        if (s3Res.ok) {
          const s = await s3Res.json();
          setS3Objects(s.objects ?? []);
        }
      }
    },
    [data.activeTenant?.id, selectedEntityId]
  );

  useEffect(() => {
    if (data.activeTenant?.id) {
      fetch(`/api/byos/connections?tenantId=${data.activeTenant.id}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((b) => b && setByosProviders(b.providers ?? []))
        .catch(() => {});
      fetch(`/api/accounting/storage?tenantId=${data.activeTenant.id}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((s) => s && setS3Objects(s.objects ?? []))
        .catch(() => {});
    }
    fetch("/api/ai/assist")
      .then((r) => (r.ok ? r.json() : null))
      .then((a) => a && setAiModelsInfo(a))
      .catch(() => {});
  }, [data.activeTenant?.id]);

  async function handleCreateTenant(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/accounting/bootstrap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: orgName,
          code: orgCode,
          pan: orgPan,
          initialEntityName: `${orgName} (${firstBranchName})`,
          initialBranchName: firstBranchName,
          isGstRegistered: firstBranchGst,
          enableTds: enableTdsFlag,
          enableTcs: enableTcsFlag,
          gstin: firstGstin,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to create tenant");
      setOrgName("");
      setStatusBanner(`Created Master Organization "${json.tenant.name}" with SAP CoA & Primary Entity.`);
      await reloadWorkspace(json.tenant.id, "ALL");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Error");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateEntity(e: React.FormEvent) {
    e.preventDefault();
    if (!data.activeTenant) return;
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/accounting/entities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: data.activeTenant.id,
          companyCode: newCoCode,
          name: newCoName,
          branchName: newBranchName,
          isGstRegistered: newIsGst,
          gstin: newGstin,
          tanNumber: newTan,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to create company/branch");
      setNewCoName("");
      setStatusBanner(`Added entity ${json.entity.company_code} (${json.entity.name})`);
      await reloadWorkspace();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Error");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleGst(entity: Entity) {
    if (!data.activeTenant) return;
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/entities", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: data.activeTenant.id,
          entityId: entity.id,
          isGstRegistered: !entity.is_gst_registered,
        }),
      });
      if (res.ok) {
        setStatusBanner(
          `Updated ${entity.company_code} GST status to ${!entity.is_gst_registered ? "GST Registered" : "Non-GST"}`
        );
        await reloadWorkspace();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleAssignMember(e: React.FormEvent) {
    e.preventDefault();
    if (!data.activeTenant) return;
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/accounting/entities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "assign_member",
          tenantId: data.activeTenant.id,
          entityId: memberEntityId || null,
          userEmail: memberEmail,
          role: memberRole,
          canCreateVoucher: memberRole !== "AUDITOR",
          canPostVoucher: memberRole === "BRANCH_MANAGER",
          canDeleteVoucher: memberCanDelete,
          canViewConsolidated: memberRole === "AUDITOR",
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "RBAC assignment failed");
      setMemberEmail("");
      setStatusBanner(`Assigned ${memberRole} access to ${json.member.user_email}`);
      await reloadWorkspace();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Error");
    } finally {
      setBusy(false);
    }
  }

  async function handlePostVoucher(e: React.FormEvent) {
    e.preventDefault();
    if (!data.activeTenant || !currentVoucherEntity || !debitAccountId || !creditAccountId) return;
    setBusy(true);
    setErrorBanner(null);

    const base = Number(taxableAmount) || 0;
    const gstAmt = currentVoucherEntity.is_gst_registered
      ? Number(((base * (Number(gstRate) || 0)) / 100).toFixed(2))
      : 0;
    const tdsAmt = Number(((base * (Number(tdsRate) || 0)) / 100).toFixed(2));
    const total = Number((base + gstAmt).toFixed(2));

    const lines = [
      {
        accountId: debitAccountId,
        debit: total,
        credit: 0,
        hsnCode: lineHsnCode,
        gstRate: currentVoucherEntity.is_gst_registered ? Number(gstRate) || 0 : 0,
        isRcm: isRcmLine,
        itemDescription: showItemDescription ? itemDescription : "",
        description: `${voucherType}: ${partyName || narration || "Posting"}`,
      },
      {
        accountId: creditAccountId,
        debit: 0,
        credit: total,
        hsnCode: lineHsnCode,
        gstRate: currentVoucherEntity.is_gst_registered ? Number(gstRate) || 0 : 0,
        isRcm: isRcmLine,
        itemDescription: showItemDescription ? itemDescription : "",
        description: `Offset (${voucherType})`,
      },
    ];

    try {
      const res = await fetch("/api/accounting/vouchers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: data.activeTenant.id,
          entityId: currentVoucherEntity.id,
          counterpartyEntityId:
            voucherType === "INTER_BRANCH" && counterpartyEntityId ? counterpartyEntityId : null,
          voucherType,
          postingDate,
          paymentTermsDays: Number(paymentTermsDays) || 30,
          narration,
          partyName,
          partyGstin: currentVoucherEntity.is_gst_registered ? partyGstin : "",
          partyPan,
          taxableAmount: base,
          gstAmount: gstAmt,
          tdsAmount: tdsAmt,
          tdsSection,
          generateEwayBill: currentVoucherEntity.is_gst_registered && generateEwayBill,
          payrollEmployee:
            voucherType === "PAYROLL"
              ? {
                  employeeName: payrollEmpName || partyName || "Employee",
                  uanNumber: payrollUan,
                  monthLabel: postingDate.slice(0, 7),
                  grossSalary: base,
                }
              : undefined,
          lines,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to post voucher");

      const voucherId = json.voucher.id as string;

      // Upload attached files to customer BYOS cloud if provided
      if (uploadFiles && uploadFiles.length > 0) {
        const fd = new FormData();
        fd.set("tenantId", data.activeTenant.id);
        fd.set("entityId", currentVoucherEntity.id);
        fd.set("voucherId", voucherId);
        fd.set(
          "provider",
          shareDocProvider === "SHARE_URL" ? "GOOGLE_DRIVE" : shareDocProvider
        );
        Array.from(uploadFiles).forEach((f) => fd.append("files", f));
        const upRes = await fetch("/api/byos/attach", { method: "POST", body: fd });
        const upJson = await upRes.json();
        if (!upRes.ok) {
          setStatusBanner(
            `Voucher ${json.voucher.voucher_number} posted! BYOS note: ${upJson.error}`
          );
        }
      } else if (shareDocName && shareDocUrl) {
        await fetch("/api/byos/attach", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId: data.activeTenant.id,
            entityId: currentVoucherEntity.id,
            voucherId,
            attachments: [
              {
                provider: shareDocProvider,
                fileName: shareDocName,
                webViewLink: shareDocUrl,
                folderPath: `/Accounting_Docs/FY_2026-27/${currentVoucherEntity.company_code}`,
              },
            ],
          }),
        });
        setShareDocName("");
        setShareDocUrl("");
      }

      setStatusBanner(
        `Posted ACID Voucher ${json.voucher.voucher_number} (txid ${json.voucher.txid})`
      );
      setNarration("");
      await reloadWorkspace();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Voucher posting error");
    } finally {
      setBusy(false);
    }
  }

  async function handleAttachToSelected(e: React.FormEvent) {
    e.preventDefault();
    if (!data.activeTenant || !selectedVoucher || !shareDocName || !shareDocUrl) return;
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/byos/attach", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: data.activeTenant.id,
          entityId: selectedVoucher.entity_id,
          voucherId: selectedVoucher.id,
          attachments: [
            {
              provider: shareDocProvider,
              fileName: shareDocName,
              webViewLink: shareDocUrl,
            },
          ],
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to attach BYOS link");
      setShareDocName("");
      setShareDocUrl("");
      setStatusBanner(`Attached cloud document metadata to ${selectedVoucher.voucher_number}`);
      await reloadWorkspace();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Attach failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleGstinLookup(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch(`/api/gst/lookup?gstin=${encodeURIComponent(gstLookupInput)}`);
      const json = await res.json();
      setGstLookupResult(json);
    } finally {
      setBusy(false);
    }
  }

  async function handleRunLedgerFunction() {
    if (!data.activeTenant) return;
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch(
        `/api/accounting/ledger-engine?tenantId=${data.activeTenant.id}`
      );
      const json = await res.json();
      setFnResult(json);
      if (res.ok) {
        setStatusBanner("Consolidated Trial Balance computed via Neon Function (ledger)!");
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleArchiveAuditPack() {
    if (!data.activeTenant) return;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/accounting/reports?tenantId=${data.activeTenant.id}&archive=true`
      );
      const json = await res.json();
      if (json.archivedAsset?.viewUrl) {
        setLastS3Url(json.archivedAsset.viewUrl);
        setStatusBanner(
          `Archived JSON Audit Pack to Neon Object Storage (${json.archivedAsset.key})`
        );
        await reloadWorkspace();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleAskAi(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setAiAnswer(null);
    try {
      const res = await fetch("/api/ai/assist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: aiPrompt }),
      });
      const json = await res.json();
      if (json.ok) {
        setAiAnswer(json.answer);
      } else {
        setAiAnswer(
          `AI Gateway notice (${res.status}): ${json.error}. ${
            json.billingWarning ? `Status: ${json.billingWarning}.` : ""
          }`
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleConnectByos(provider: "GOOGLE_DRIVE" | "ONEDRIVE" | "DROPBOX") {
    if (!data.activeTenant) return;
    const res = await fetch("/api/byos/connections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tenantId: data.activeTenant.id,
        provider,
        mode: "oauth_url",
      }),
    });
    const json = await res.json();
    if (json.authUrl) {
      window.location.href = json.authUrl;
    } else {
      // Save folder configuration & inform user about OAuth credentials
      await fetch("/api/byos/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: data.activeTenant.id,
          provider,
          mode: "save_folder",
          rootFolderPath: "/Accounting_Docs/FY_2026-27",
        }),
      });
      setStatusBanner(json.message);
      await reloadWorkspace();
    }
  }

  async function handleAutoFetchGstinForOnboarding(gstinVal: string) {
    if (!gstinVal.trim()) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/gst/lookup?gstin=${encodeURIComponent(gstinVal.trim())}`);
      const json = await res.json();
      if (json.ok) {
        const legal = json.legalName || json.tradeName || "";
        if (legal) setOrgName(legal);
        setOrgPan(gstinVal.trim().toUpperCase().slice(2, 12));
        setFirstBranchGst(true);
        setStatusBanner(`Auto-filled organization from GSTN: ${legal || gstinVal}`);
      } else {
        setErrorBanner(json.error ?? "GSTIN fetch failed");
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSuggestVoucherCompliance() {
    setBusy(true);
    try {
      const res = await fetch("/api/ml/orchestrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemOrNarration: `${narration} ${itemDescription} ${partyName}`.trim() || "office expense",
          voucherType,
          amount: Number(taxableAmount) || 0,
          hasPan: Boolean(partyPan || partyGstin),
          isGstEntity: currentVoucherEntity?.is_gst_registered ?? true,
        }),
      });
      const json = await res.json();
      setMlSuggestion(json);
      setStatusBanner("ML Suggestion ready below (Suggest-Only — confirm before posting).");
    } finally {
      setBusy(false);
    }
  }

  async function handleParseDocument(file: File) {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.set("file", file);
      const res = await fetch("/api/ml/parse-document", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Document parse failed");
      if (json.extracted?.partyGstin) setPartyGstin(json.extracted.partyGstin);
      if (json.extracted?.partyPan) setPartyPan(json.extracted.partyPan);
      if (json.extracted?.suggestedAmount) setTaxableAmount(String(json.extracted.suggestedAmount));
      if (json.extracted?.narrationPreview) setNarration(json.extracted.narrationPreview);
      setMlSuggestion(json.mlOrchestration ?? json);
      setStatusBanner(
        `Extracted draft from ${file.name} (${json.detectedFormat}). Review & confirm before posting!`
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Parse error");
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    await authClient.signOut();
    window.location.assign("/auth/sign-in");
  }

  const selectedAttachments = useMemo(() => {
    if (!selectedVoucher) return [];
    return (data.workspace?.attachments ?? []).filter(
      (a) => a.voucher_id === selectedVoucher.id
    );
  }, [data.workspace, selectedVoucher]);

  const currentVoucherFeatures = useMemo(
    () =>
      parseEntityFeatures(
        currentVoucherEntity?.feature_flags,
        currentVoucherEntity?.is_gst_registered
      ),
    [currentVoucherEntity]
  );

  const tenantModuleSummary = useMemo(() => {
    const list = entities.map((e) => parseEntityFeatures(e.feature_flags, e.is_gst_registered));
    return {
      gst: list.some((f) => f.gst || f.ewayBill),
      statutory: list.some((f) => f.tds || f.tcs || f.payroll),
      manufacturing: list.some((f) => f.manufacturing || f.bom || f.jobWork || f.batchTracking),
    };
  }, [entities]);

  const navItems: Array<{ id: TabId; tcode: string; label: string; icon: typeof Building2 }> = [
    { id: "dashboard", tcode: "F-01", label: "Master & Statements", icon: Layers },
    { id: "vouchers", tcode: "FB50", label: "Voucher & BYOS", icon: FileText },
    { id: "entities", tcode: "OB52", label: "Modules & Companies", icon: Building2 },
    ...(tenantModuleSummary.manufacturing
      ? [{ id: "manufacturing" as const, tcode: "PP01", label: "Manufacturing / BOM", icon: Factory }]
      : []),
    { id: "inventory", tcode: "MMBE", label: "Inventory & Units", icon: Package },
    { id: "parties", tcode: "FBL5N", label: "Parties, Loans & Aging", icon: Users },
    { id: "exceptions", tcode: "EXCP", label: "Exceptions & BRS", icon: AlertTriangle },
    ...(tenantModuleSummary.gst
      ? [{ id: "gst" as const, tcode: "J1IG", label: "GST, EWB & 9/9C", icon: ShieldCheck }]
      : []),
    ...(tenantModuleSummary.statutory
      ? [{ id: "statutory" as const, tcode: "J1IN", label: "TDS, FVU & Payroll", icon: Landmark }]
      : []),
    { id: "byos", tcode: "CLOUD", label: "BYOS & Neon S3", icon: Cloud },
    { id: "ml", tcode: "ML-HUB", label: "ML Orchestrator", icon: Sparkles },
    { id: "ai", tcode: "AI-CO", label: "SAP AI Copilot", icon: Bot },
    ...(data.access?.role === "MASTER_ADMIN"
      ? [{ id: "admin" as const, tcode: "SM59", label: "Admin Control", icon: Sliders }]
      : []),
  ];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top SAP Command Bar */}
      <header className="border-b border-slate-800 bg-slate-900/95 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-bold text-sm">
            SAP
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-semibold text-white">FinLedger ERP Cloud</span>
              <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                Lakebase Postgres + Neon
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Multi-Tenant • GST/Non-GST Branches • Multi-Cloud BYOS Vault
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data.tenants.length > 0 && (
            <select
              value={data.activeTenant?.id ?? ""}
              onChange={(e) => reloadWorkspace(e.target.value, "ALL")}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
            >
              {data.tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  Org {t.code}: {t.name} ({t.fiscal_year})
                </option>
              ))}
            </select>
          )}

          {entities.length > 0 && (
            <select
              value={selectedEntityId}
              onChange={(e) => {
                setSelectedEntityId(e.target.value);
                reloadWorkspace(data.activeTenant?.id, e.target.value);
              }}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
            >
              <option value="ALL">Consolidated (All {entities.length} Entities)</option>
              {entities.map((ent) => (
                <option key={ent.id} value={ent.id}>
                  {ent.company_code} — {ent.name} ({ent.is_gst_registered ? "GST" : "Non-GST"})
                </option>
              ))}
            </select>
          )}

          {entities.length > 0 && (
            <button
              type="button"
              onClick={() => setActiveTab("exceptions")}
              title="Exceptions & GSTIN Cancellation/Suspension Alerts"
              className="relative inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-xs text-amber-200 hover:bg-amber-500/25"
            >
              <Bell className="h-3.5 w-3.5" />
              <span>
                {(data.financials?.exceptions?.negativeStock?.length ?? 0) +
                  (data.financials?.exceptions?.negativeLedgers?.length ?? 0) +
                  (data.financials?.exceptions?.incompleteVouchers?.length ?? 0) +
                  (data.financials?.exceptions?.tdsExceptions?.length ?? 0) +
                  (data.financials?.exceptions?.tcsExceptions?.length ?? 0) +
                  (data.financials?.exceptions?.ewayExceptions?.length ?? 0) +
                  (data.financials?.exceptions?.gstrExceptions?.length ?? 0)}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => reloadWorkspace()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs hover:bg-slate-700"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Sync
          </button>

          <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs">
            <span className="text-slate-300">{data.user.email}</span>
            <button
              type="button"
              onClick={handleSignOut}
              className="text-rose-400 hover:text-rose-300"
              title="Sign Out"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </header>

      {(statusBanner || errorBanner) && (
        <div className="px-4 pt-3">
          {statusBanner && (
            <div className="mb-2 flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-200">
              <span>{statusBanner}</span>
              <button onClick={() => setStatusBanner(null)} className="underline">
                Dismiss
              </button>
            </div>
          )}
          {errorBanner && (
            <div className="mb-2 flex items-center justify-between rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-200">
              <span>{errorBanner}</span>
              <button onClick={() => setErrorBanner(null)} className="underline">
                Dismiss
              </button>
            </div>
          )}
        </div>
      )}

      {/* First-Time Tenant Creation if user has no organization yet */}
      {!data.activeTenant ? (
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-xl rounded-2xl border border-slate-800 bg-slate-900 p-8">
            <h2 className="text-xl font-semibold text-white">
              Create Your Master Client / Organization (Level 1)
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Create an isolated SAP Tenant (e.g. Rama Group). Inside this organization, you can add
              unlimited GST & Non-GST companies/branches and link your Google Drive / OneDrive / Dropbox.
            </p>
            <form onSubmit={handleCreateTenant} className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="block text-xs text-slate-300 mb-1">Organization / Group Name</label>
                <input
                  required
                  value={orgName}
                  onChange={(e) => setOrgName(e.target.value)}
                  placeholder="e.g. Rama Enterprises Pvt Ltd"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">SAP Client Code</label>
                <input
                  value={orgCode}
                  onChange={(e) => setOrgCode(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">Corporate PAN</label>
                <input
                  value={orgPan}
                  onChange={(e) => setOrgPan(e.target.value)}
                  placeholder="AAACR1234F"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white uppercase"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">Primary Branch</label>
                <input
                  value={firstBranchName}
                  onChange={(e) => setFirstBranchName(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">GST Status</label>
                <select
                  value={firstBranchGst ? "YES" : "NO"}
                  onChange={(e) => setFirstBranchGst(e.target.value === "YES")}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                >
                  <option value="YES">GST Registered (GSTIN Active)</option>
                  <option value="NO">Non-GST / Unregistered</option>
                </select>
              </div>
              {firstBranchGst && (
                <div className="sm:col-span-2">
                  <label className="block text-xs text-slate-300 mb-1">
                    Primary GSTIN (Auto-Fetch Legal Name &amp; PAN)
                  </label>
                  <div className="flex gap-2">
                    <input
                      value={firstGstin}
                      onChange={(e) => setFirstGstin(e.target.value)}
                      placeholder="00AAAAA0000A1ZT"
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white uppercase"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleAutoFetchGstinForOnboarding(firstGstin)}
                      className="rounded-lg bg-sky-500/20 border border-sky-500/40 px-3 py-2 text-xs text-sky-200"
                    >
                      Auto-Fetch GSTIN
                    </button>
                  </div>
                </div>
              )}
              <div className="sm:col-span-2 flex flex-wrap gap-4 text-xs text-slate-300">
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={enableTdsFlag}
                    onChange={(e) => setEnableTdsFlag(e.target.checked)}
                  />
                  Auto-Provision TDS Ledgers
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={enableTcsFlag}
                    onChange={(e) => setEnableTcsFlag(e.target.checked)}
                  />
                  Auto-Provision TCS Ledgers
                </label>
              </div>
              <div className="sm:col-span-2">
                <button
                  disabled={busy}
                  type="submit"
                  className="w-full rounded-lg bg-emerald-500 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400"
                >
                  {busy ? "Provisioning SAP Tenant..." : "Initialize Master Organization & SAP CoA"}
                </button>
              </div>
            </form>
          </div>
        </main>
      ) : (
        <div className="flex-1 flex flex-col lg:flex-row">
          {/* SAP Left Navigation */}
          <aside className="w-full lg:w-64 border-b lg:border-b-0 lg:border-r border-slate-800 bg-slate-900/50 p-3 flex flex-row lg:flex-col gap-1 overflow-x-auto">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium whitespace-nowrap transition ${
                    active
                      ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                      : "text-slate-300 hover:bg-slate-800/60"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="font-mono text-[10px] text-slate-400">{item.tcode}</span>
                  <span>{item.label}</span>
                </button>
              );
            })}

            <div className="hidden lg:block mt-auto pt-4 border-t border-slate-800 space-y-2 text-[11px] text-slate-400">
              <div className="flex items-center justify-between">
                <span>Role</span>
                <span className="text-emerald-300 font-mono">{data.access?.role}</span>
              </div>
              <div className="flex items-center justify-between">
                <span>Entities</span>
                <span className="text-white">{entities.length} Active</span>
              </div>
              <div className="flex items-center justify-between">
                <span>BYOS Policy</span>
                <span className="text-sky-300">Zero Server Blob</span>
              </div>
            </div>
          </aside>

          {/* Main Workspace Canvas */}
          <main className="flex-1 p-4 lg:p-6 space-y-6 overflow-y-auto">
            {activeTab === "dashboard" && (
              <div className="space-y-6">
                {/* Gateway of Tally Classic Light Home Screen (Exact Tally Prime GOLD Match) */}
                <div className="rounded-sm border-2 border-[#2b5c8f] bg-white overflow-hidden shadow-xl text-slate-900">
                  <div className="bg-[#2b5c8f] border-b border-[#1e4074] px-4 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-white">
                    <div className="flex items-center gap-3 font-bold">
                      <span className="text-amber-300 font-extrabold tracking-tight text-sm">
                        TallyPrime <span className="text-[11px] font-semibold">GOLD</span>
                      </span>
                      <span className="bg-[#1e4074] px-2.5 py-0.5 rounded-sm border border-sky-400/30">
                        Gateway of Tally
                      </span>
                      <span className="text-sky-100 font-medium">
                        {data.activeTenant.name} • FY {data.activeTenant.fiscal_year || "1-Apr-26 to 31-Mar-27"}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="text-sky-100">Vouchers: {data.workspace?.vouchers.length ?? 0}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setVoucherType("SALES");
                          setActiveTab("vouchers");
                        }}
                        className="rounded-sm bg-amber-400 px-2.5 py-0.5 font-bold text-slate-950 hover:bg-amber-300"
                      >
                        F8: Create Voucher
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-12 bg-white">
                    {/* Left Column: Current Period, Date, Company Name & Date of Last Entry, Data Exceptions, GSTR-9 */}
                    <div className="lg:col-span-7 p-4 border-b lg:border-b-0 lg:border-r border-[#c8daee] flex flex-col justify-between gap-4 bg-white">
                      <div className="space-y-3">
                        <div className="grid grid-cols-2 gap-3 border-b border-[#d9e6f3] pb-2 text-xs">
                          <div>
                            <div className="text-[10px] uppercase tracking-wider text-[#2b5c8f] font-bold">
                              CURRENT PERIOD
                            </div>
                            <div className="text-slate-900 font-bold mt-0.5">
                              1-Apr-26 to 31-Mar-27
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="text-[10px] uppercase tracking-wider text-[#2b5c8f] font-bold">
                              CURRENT DATE
                            </div>
                            <div className="text-slate-900 font-bold mt-0.5">
                              {data.workspace?.vouchers[0]?.posting_date || "2026-12-07"}
                            </div>
                          </div>
                        </div>

                        <div>
                          <div className="grid grid-cols-3 text-[10px] uppercase tracking-wider text-[#4b749f] font-bold border-b border-[#d9e6f3] pb-1 mb-1">
                            <span className="col-span-2">NAME OF COMPANY</span>
                            <span className="text-right">DATE OF LAST ENTRY</span>
                          </div>
                          <div className="space-y-1 max-h-40 overflow-y-auto">
                            {entities.map((ent) => {
                              const entVouchers = (data.workspace?.vouchers ?? []).filter(
                                (v) => v.entity_id === ent.id
                              );
                              const lastDt = entVouchers[0]?.posting_date || "No Vouchers";
                              return (
                                <button
                                  key={ent.id}
                                  type="button"
                                  onClick={() => {
                                    setVoucherEntityId(ent.id);
                                    setVoucherType("SALES");
                                    setActiveTab("vouchers");
                                  }}
                                  className={`w-full grid grid-cols-3 text-left px-2 py-1.5 rounded-sm text-xs transition ${
                                    voucherEntityId === ent.id
                                      ? "bg-[#fef3c7] text-slate-950 font-bold border border-amber-400"
                                      : "text-slate-800 hover:bg-[#eef5fc]"
                                  }`}
                                >
                                  <span className="col-span-2 truncate font-semibold">
                                    {ent.name} ({ent.company_code}) — {ent.is_gst_registered ? "GST" : "Non-GST"}
                                  </span>
                                  <span className="text-right font-mono text-[11px] text-slate-700 font-semibold">
                                    {lastDt}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>

                      <div className="space-y-2.5 pt-2">
                        <button
                          type="button"
                          onClick={() => setActiveTab("exceptions")}
                          className="text-xs font-bold text-slate-900 hover:underline flex items-center gap-1.5"
                        >
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                          * (e) Data exceptions exist (
                          {(data.financials?.exceptions?.incompleteVouchers.length ?? 0) +
                            (data.financials?.exceptions?.negativeLedgers.length ?? 0) +
                            (data.financials?.exceptions?.negativeStock.length ?? 0)}{" "}
                          pending)
                        </button>
                        <div className="rounded-sm border border-[#2b5c8f] bg-[#f4f8fd] overflow-hidden text-xs">
                          <div className="bg-[#2b5c8f] text-white px-3 py-1 font-bold flex items-center justify-between">
                            <span>Simplify GSTR-1 / 2A / 2B / 3B &amp; GSTR-9 Filing</span>
                            <button
                              type="button"
                              onClick={() => setActiveTab("gst")}
                              className="rounded-sm bg-white px-2 py-0.5 text-[11px] font-bold text-[#103057] hover:bg-amber-200"
                            >
                              F7: Open GST Returns
                            </button>
                          </div>
                          <div className="px-3 py-2 text-[11px] text-slate-700">
                            Export Annual &amp; Monthly GSTN JSON ready-to-upload data directly from your Double-Entry Books.
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Right Column: Classic Bordered Ice-Blue Gateway of Tally Menu Box */}
                    <div className="lg:col-span-5 p-4 flex items-center justify-center bg-[#f8fbff]">
                      <div className="w-full max-w-sm border border-[#7ea7d8] bg-[#e6eff9] overflow-hidden text-xs shadow-sm">
                        <div className="bg-[#2b5c8f] px-3 py-1.5 text-center font-bold text-white">
                          Gateway of Tally
                        </div>
                        <div className="p-3 space-y-2.5 text-slate-900">
                          <div>
                            <div className="text-[10px] uppercase tracking-wider text-[#4a74a8] font-bold px-2 mb-0.5">
                              MASTERS
                            </div>
                            <div className="space-y-0.5">
                              <button
                                type="button"
                                onClick={() => setActiveTab("entities")}
                                className="w-full text-left px-3 py-1 bg-[#fbbf24] text-slate-950 font-bold"
                              >
                                Create (Company / Branch)
                              </button>
                              <button
                                type="button"
                                onClick={() => setActiveTab("parties")}
                                className="w-full text-left px-3 py-1 hover:bg-[#fbbf24]/60 font-medium"
                              >
                                Alter (Party, Ledger &amp; Items)
                              </button>
                              <button
                                type="button"
                                onClick={() => setActiveTab("inventory")}
                                className="w-full text-left px-3 py-1 hover:bg-[#fbbf24]/60 font-medium"
                              >
                                CHart of Accounts &amp; Inventory
                              </button>
                            </div>
                          </div>

                          <div>
                            <div className="text-[10px] uppercase tracking-wider text-[#4a74a8] font-bold px-2 mb-0.5">
                              TRANSACTIONS
                            </div>
                            <div className="space-y-0.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setVoucherType("SALES");
                                  setActiveTab("vouchers");
                                }}
                                className="w-full text-left px-3 py-1 hover:bg-[#fbbf24]/60 font-semibold"
                              >
                                Vouchers (F8 Sales / F9 Purchase / F7 JV)
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setVoucherType("MANUFACTURING");
                                  setActiveTab("vouchers");
                                }}
                                className="w-full text-left px-3 py-1 hover:bg-[#fbbf24]/60 font-medium"
                              >
                                Stock Journal (Transfer of Materials)
                              </button>
                              <button
                                type="button"
                                onClick={() => setActiveTab("vouchers")}
                                className="w-full text-left px-3 py-1 hover:bg-[#fbbf24]/60 font-medium"
                              >
                                Day BooK &amp; Alter Vouchers
                              </button>
                            </div>
                          </div>

                          <div>
                            <div className="text-[10px] uppercase tracking-wider text-[#4a74a8] font-bold px-2 mb-0.5">
                              UTILITIES
                            </div>
                            <div className="space-y-0.5">
                              <button
                                type="button"
                                onClick={() => setActiveTab("exceptions")}
                                className="w-full text-left px-3 py-1 hover:bg-[#fbbf24]/60 font-medium"
                              >
                                BaNking &amp; Exceptions Check
                              </button>
                              <button
                                type="button"
                                onClick={() => setActiveTab("admin")}
                                className="w-full text-left px-3 py-1 hover:bg-[#fbbf24]/60 font-medium"
                              >
                                Cloud Sync / ML Control
                              </button>
                            </div>
                          </div>

                          <div>
                            <div className="text-[10px] uppercase tracking-wider text-[#4a74a8] font-bold px-2 mb-0.5">
                              REPORTS
                            </div>
                            <div className="grid grid-cols-2 gap-0.5">
                              <button
                                type="button"
                                onClick={() => setActiveTab("gst")}
                                className="text-left px-2.5 py-1 hover:bg-[#fbbf24]/60 font-medium"
                              >
                                GST Returns (1/2B/3B/9)
                              </button>
                              <button
                                type="button"
                                onClick={() => setActiveTab("statutory")}
                                className="text-left px-2.5 py-1 hover:bg-[#fbbf24]/60 font-medium"
                              >
                                TDS / FVU / Payroll
                              </button>
                              <button
                                type="button"
                                onClick={() => setActiveTab("inventory")}
                                className="text-left px-2.5 py-1 hover:bg-[#fbbf24]/60 font-medium"
                              >
                                Stock Summary
                              </button>
                              <button
                                type="button"
                                onClick={() => setActiveTab("parties")}
                                className="text-left px-2.5 py-1 hover:bg-[#fbbf24]/60 font-medium"
                              >
                                Ratio / AR-AP Aging
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                  <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
                    <div className="text-[11px] text-slate-400">Manufacturing Account</div>
                    <div className="mt-1 text-lg font-semibold text-amber-300 font-mono">
                      ₹{(data.financials?.manufacturingAccount?.costOfProduction ?? 0).toLocaleString("en-IN")}
                    </div>
                    <div className="mt-1 text-[10px] text-slate-500">Cost of Production (RM + Job)</div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
                    <div className="text-[11px] text-slate-400">Trading Account (Gross Profit)</div>
                    <div className="mt-1 text-lg font-semibold text-emerald-300 font-mono">
                      ₹{(data.financials?.tradingAccount?.grossProfit ?? 0).toLocaleString("en-IN")}
                    </div>
                    <div className="mt-1 text-[10px] text-slate-500">
                      Closing Stock: ₹{(data.financials?.tradingAccount?.closingStock ?? 0).toLocaleString("en-IN")}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
                    <div className="text-[11px] text-slate-400">Profit &amp; Loss (Net Profit)</div>
                    <div className="mt-1 text-lg font-semibold text-white font-mono">
                      ₹{(data.financials?.pnl.netProfit ?? 0).toLocaleString("en-IN")}
                    </div>
                    <div className="mt-1 text-[10px] text-slate-500">
                      Rev ₹{(data.financials?.pnl.revenue ?? 0).toLocaleString("en-IN")} • Exp ₹
                      {(data.financials?.pnl.expenses ?? 0).toLocaleString("en-IN")}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
                    <div className="text-[11px] text-slate-400">Balance Sheet</div>
                    <div className="mt-1 text-lg font-semibold text-sky-300 font-mono">
                      ₹{(data.financials?.balanceSheet.assets ?? 0).toLocaleString("en-IN")}
                    </div>
                    <div className="mt-1 text-[10px] text-emerald-400">
                      Liab+Eq: ₹{(data.financials?.balanceSheet.liabilitiesAndEquity ?? 0).toLocaleString("en-IN")}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
                    <div className="text-[11px] text-slate-400">Cash Flow Statement</div>
                    <div className="mt-1 text-lg font-semibold text-emerald-300 font-mono">
                      ₹{(data.financials?.cashFlow?.netCashClosing ?? 0).toLocaleString("en-IN")}
                    </div>
                    <div className="mt-1 text-[10px] text-slate-500">
                      Op: ₹{(data.financials?.cashFlow?.operatingCashFlow ?? 0).toLocaleString("en-IN")} • Fin: ₹
                      {(data.financials?.cashFlow?.financingCashFlow ?? 0).toLocaleString("en-IN")}
                    </div>
                  </div>
                </div>

                <BusinessChartsPanel
                  branches={data.financials?.branchStatements ?? []}
                  aging={data.financials?.aging}
                />

                <BranchComparisonPanel branches={data.financials?.branchStatements ?? []} />

                {/* Live Realtime Stream */}
                {sealedVouchers && data.activeTenant && (
                  <LiveVouchersFeed
                    tenantId={data.activeTenant.id}
                    initialVouchers={data.workspace?.vouchers ?? []}
                    sealedQuery={sealedVouchers}
                    onSelectVoucher={(v) => {
                      setSelectedVoucher(v);
                      setActiveTab("vouchers");
                    }}
                  />
                )}

                {/* Trial Balance + Neon Function Engine */}
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div>
                      <h3 className="text-sm font-semibold text-white">
                        SAP Consolidated Trial Balance & GL Summary
                      </h3>
                      <p className="text-xs text-slate-400">
                        Run live in-app or execute remotely on Neon Function (`ledger`)
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleRunLedgerFunction}
                        disabled={busy}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/20 border border-sky-500/40 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/30"
                      >
                        <Database className="h-3.5 w-3.5" /> Compute via Neon Function
                      </button>
                      <button
                        type="button"
                        onClick={handleArchiveAuditPack}
                        disabled={busy}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/30"
                      >
                        <Upload className="h-3.5 w-3.5" /> Archive Audit Pack to Neon S3
                      </button>
                    </div>
                  </div>

                  {lastS3Url && (
                    <div className="mb-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-200">
                      Neon Object Storage Presigned URL:{" "}
                      <a href={lastS3Url} target="_blank" rel="noreferrer" className="underline">
                        Download Audit Pack JSON
                      </a>
                    </div>
                  )}

                  {fnResult && (
                    <pre className="mb-3 max-h-40 overflow-auto rounded-lg bg-slate-950 p-3 text-[11px] text-sky-200 border border-slate-800">
                      {JSON.stringify(fnResult, null, 2)}
                    </pre>
                  )}

                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-800 text-slate-400">
                        <tr>
                          <th className="py-2 pr-3">GL Code</th>
                          <th className="py-2 pr-3">Account Name</th>
                          <th className="py-2 pr-3">Group</th>
                          <th className="py-2 pr-3 text-right">Debit</th>
                          <th className="py-2 pr-3 text-right">Credit</th>
                          <th className="py-2 text-right">Net Balance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {(data.financials?.trialBalance ?? []).slice(0, 20).map((row) => (
                          <tr key={row.accountId}>
                            <td className="py-1.5 pr-3 font-mono text-emerald-300">
                              {row.glCode}
                            </td>
                            <td className="py-1.5 pr-3 text-slate-200">{row.name}</td>
                            <td className="py-1.5 pr-3 text-slate-400">{row.accountGroup}</td>
                            <td className="py-1.5 pr-3 text-right font-mono">
                              {row.totalDebit.toFixed(2)}
                            </td>
                            <td className="py-1.5 pr-3 text-right font-mono">
                              {row.totalCredit.toFixed(2)}
                            </td>
                            <td className="py-1.5 text-right font-mono text-white">
                              {row.netBalance.toFixed(2)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {activeTab === "vouchers" && (
              <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
                {/* WYSIWYG Tally Sales/Purchase/Journal/Stock-Journal Studio (Full Width) or Classic FB50 Entry */}
                <div
                  className={
                    voucherType === "SALES" ||
                    voucherType === "PURCHASE" ||
                    voucherType === "JOURNAL" ||
                    voucherType === "MANUFACTURING"
                      ? "xl:col-span-3 space-y-4"
                      : "xl:col-span-2 space-y-4"
                  }
                >
                  {voucherType === "SALES" ||
                  voucherType === "PURCHASE" ||
                  voucherType === "JOURNAL" ||
                  voucherType === "MANUFACTURING" ? (
                    <SalesInvoiceStudio
                      tenantId={data.activeTenant.id}
                      entities={entities}
                      selectedEntityId={voucherEntityId}
                      onSelectEntityId={setVoucherEntityId}
                      voucherType={voucherType}
                      onSwitchVoucherType={setVoucherType}
                      accounts={entityAccounts}
                      trialBalance={data.financials?.trialBalance ?? []}
                      parties={data.workspace?.partyProfiles ?? []}
                      inventoryItems={data.workspace?.inventoryItems ?? []}
                      lastPostedVoucher={data.workspace?.vouchers[0] ?? null}
                      alteringVoucher={alteringVoucher}
                      alteringLines={(data.workspace?.journalLines ?? []).filter(
                        (l) => l.voucher_id === alteringVoucher?.id
                      )}
                      onCancelAlter={() => setAlteringVoucher(null)}
                      onReloadWorkspace={reloadWorkspace}
                      onStatus={setStatusBanner}
                      onError={setErrorBanner}
                    />
                  ) : (
                    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
                      <div className="flex items-center justify-between mb-4">
                        <div>
                          <h2 className="text-base font-semibold text-white">
                            FB50 — Double-Entry Voucher & Multi-Cloud BYOS Attachment
                          </h2>
                          <p className="text-xs text-slate-400">
                            {currentVoucherEntity?.is_gst_registered
                              ? "GST Registered Entity: GSTIN, E-Way Bill & E-Invoice fields active"
                              : "Non-GST Entity: GST fields hidden for high-speed regular / TDS entry"}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setVoucherType("SALES")}
                          className="rounded-lg bg-emerald-500/20 border border-emerald-500/40 px-3 py-1 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/30"
                        >
                          Switch to F8: Sales Invoice Studio
                        </button>
                      </div>

                    <form onSubmit={handlePostVoucher} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs text-slate-300 mb-1">Company / Branch</label>
                        <select
                          value={voucherEntityId}
                          onChange={(e) => setVoucherEntityId(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                        >
                          {entities.map((ent) => (
                            <option key={ent.id} value={ent.id}>
                              {ent.company_code} — {ent.name} ({ent.is_gst_registered ? "GST" : "Non-GST"})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs text-slate-300 mb-1">Voucher Type</label>
                        <select
                          value={voucherType}
                          onChange={(e) =>
                            setVoucherType(e.target.value as typeof voucherType)
                          }
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                        >
                          <option value="PURCHASE">Purchase Voucher</option>
                          <option value="SALES">Sales Voucher</option>
                          <option value="JOURNAL">Journal Entry (JV)</option>
                          <option value="BANK">Bank Receipt / Payment</option>
                          <option value="EXPENSE">Expense Voucher</option>
                          {entities.length > 1 && (
                            <option value="INTER_BRANCH">Inter-Branch Transfer (Auto-Sync)</option>
                          )}
                          {(currentVoucherFeatures.manufacturing || currentVoucherFeatures.jobWork) && (
                            <option value="MANUFACTURING">Manufacturing / Process Voucher</option>
                          )}
                          {currentVoucherFeatures.payroll && (
                            <option value="PAYROLL">Salary &amp; Statutory Payroll (EPF/ESI)</option>
                          )}
                        </select>
                      </div>

                      {voucherType === "INTER_BRANCH" && (
                        <div className="sm:col-span-2">
                          <label className="block text-xs text-sky-300 mb-1">
                            Counterparty Branch (Auto-mirrored entry will post in target branch)
                          </label>
                          <select
                            value={counterpartyEntityId}
                            onChange={(e) => setCounterpartyEntityId(e.target.value)}
                            className="w-full rounded-lg border border-sky-500/40 bg-slate-950 px-3 py-2 text-xs text-white"
                          >
                            <option value="">Select target branch...</option>
                            {entities
                              .filter((e) => e.id !== voucherEntityId)
                              .map((e) => (
                                <option key={e.id} value={e.id}>
                                  {e.company_code} — {e.name}
                                </option>
                              ))}
                          </select>
                        </div>
                      )}

                      <div>
                        <label className="block text-xs text-slate-300 mb-1">Posting Date</label>
                        <input
                          type="date"
                          value={postingDate}
                          onChange={(e) => setPostingDate(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                        />
                      </div>

                      <div>
                        <label className="block text-xs text-slate-300 mb-1">Party / Employee Name</label>
                        <input
                          value={partyName}
                          onChange={(e) => setPartyName(e.target.value)}
                          placeholder="e.g. Tata Consultancy / Vendor"
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                        />
                      </div>

                      <div>
                        <label className="block text-xs text-slate-300 mb-1">Debit GL Account</label>
                        <select
                          value={debitAccountId}
                          onChange={(e) => setDebitAccountId(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                        >
                          {entityAccounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.gl_code} — {a.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs text-slate-300 mb-1">Credit GL Account</label>
                        <select
                          value={creditAccountId}
                          onChange={(e) => setCreditAccountId(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                        >
                          {entityAccounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.gl_code} — {a.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs text-slate-300 mb-1">Base / Taxable Amount (₹)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={taxableAmount}
                          onChange={(e) => setTaxableAmount(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white font-mono"
                        />
                      </div>

                      {(currentVoucherFeatures.tds || currentVoucherFeatures.tcs) && (
                        <div>
                          <label className="block text-xs text-slate-300 mb-1">TDS / TCS Rate (%) &amp; Section</label>
                          <div className="flex gap-2">
                            <input
                              type="number"
                              step="0.5"
                              value={tdsRate}
                              onChange={(e) => setTdsRate(e.target.value)}
                              className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2 py-2 text-xs text-white font-mono"
                            />
                            <input
                              value={tdsSection}
                              onChange={(e) => setTdsSection(e.target.value)}
                              placeholder="194J"
                              className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2 py-2 text-xs text-white"
                            />
                            <input
                              value={partyPan}
                              onChange={(e) => setPartyPan(e.target.value)}
                              placeholder="Party PAN"
                              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2 py-2 text-xs text-white uppercase"
                            />
                          </div>
                        </div>
                      )}

                      {currentVoucherFeatures.gst && (
                        <>
                          <div>
                            <label className="block text-xs text-emerald-300 mb-1">GST Document Type &amp; Party GSTIN</label>
                            <div className="flex gap-2">
                              <select
                                value={gstDocType}
                                onChange={(e) => setGstDocType(e.target.value as typeof gstDocType)}
                                className="rounded-lg border border-emerald-500/30 bg-slate-950 px-2 py-2 text-xs text-white"
                              >
                                <option value="TAX_INVOICE">Tax Invoice</option>
                                <option value="BILL_OF_SUPPLY">Bill of Supply</option>
                                <option value="DELIVERY_CHALLAN">Delivery Challan</option>
                                <option value="SELF_INVOICE">Self-Invoice (RCM)</option>
                              </select>
                              <input
                                value={partyGstin}
                                onChange={(e) => setPartyGstin(e.target.value)}
                                placeholder="Party GSTIN"
                                className="flex-1 rounded-lg border border-emerald-500/30 bg-slate-950 px-3 py-2 text-xs text-white uppercase"
                              />
                            </div>
                          </div>
                          <div>
                            <label className="block text-xs text-emerald-300 mb-1">GST Rate (%) &amp; E-Way Bill</label>
                            <div className="flex items-center gap-3">
                              <select
                                value={gstDocType === "BILL_OF_SUPPLY" ? "0" : gstRate}
                                onChange={(e) => setGstRate(e.target.value)}
                                className="rounded-lg border border-emerald-500/30 bg-slate-950 px-3 py-2 text-xs text-white"
                              >
                                <option value="0">0% Exempt</option>
                                <option value="5">5% GST</option>
                                <option value="12">12% GST</option>
                                <option value="18">18% GST</option>
                                <option value="28">28% GST</option>
                              </select>
                              <label className="inline-flex items-center gap-1.5 text-xs text-slate-300">
                                <input
                                  type="checkbox"
                                  checked={generateEwayBill}
                                  onChange={(e) => setGenerateEwayBill(e.target.checked)}
                                />
                                Generate E-Way Bill
                              </label>
                            </div>
                            {Number(taxableAmount) >= 50000 && (
                              <div className="mt-1 rounded bg-amber-500/15 border border-amber-500/30 px-2 py-1 text-[10px] text-amber-200">
                                Proactive Alert: Value &gt;= ₹50,000 — E-Way Bill Required u/r 138!
                              </div>
                            )}
                          </div>
                        </>
                      )}

                      {voucherType === "PAYROLL" && (
                        <>
                          <div>
                            <label className="block text-xs text-sky-300 mb-1">Employee Name</label>
                            <input
                              value={payrollEmpName}
                              onChange={(e) => setPayrollEmpName(e.target.value)}
                              placeholder="Employee Full Name"
                              className="w-full rounded-lg border border-sky-500/30 bg-slate-950 px-3 py-2 text-xs text-white"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-sky-300 mb-1">EPF UAN Number</label>
                            <input
                              value={payrollUan}
                              onChange={(e) => setPayrollUan(e.target.value)}
                              placeholder="100123456789"
                              className="w-full rounded-lg border border-sky-500/30 bg-slate-950 px-3 py-2 text-xs text-white"
                            />
                          </div>
                        </>
                      )}

                      <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950 p-2.5 text-xs">
                        <div className="flex flex-wrap items-center gap-3">
                          <label className="inline-flex items-center gap-1.5 text-slate-300">
                            <input
                              type="checkbox"
                              checked={showItemDescription}
                              onChange={(e) => setShowItemDescription(e.target.checked)}
                            />
                            Show Item Description
                          </label>
                          <label className="inline-flex items-center gap-1.5 text-amber-300">
                            <input
                              type="checkbox"
                              checked={isRcmLine}
                              onChange={(e) => setIsRcmLine(e.target.checked)}
                            />
                            RCM Applicable (Sec 9(3))
                          </label>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="cursor-pointer rounded bg-sky-500/20 border border-sky-500/40 px-2.5 py-1 text-[11px] text-sky-200">
                            Parse PDF/JPG/CSV Draft
                            <input
                              type="file"
                              accept=".pdf,.csv,.txt,.xlsx,.xls,.png,.jpg,.jpeg"
                              className="hidden"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) handleParseDocument(f);
                              }}
                            />
                          </label>
                          <button
                            type="button"
                            onClick={handleSuggestVoucherCompliance}
                            disabled={busy}
                            className="rounded bg-emerald-500/20 border border-emerald-500/40 px-2.5 py-1 text-[11px] text-emerald-200"
                          >
                            ML Suggest (Tax/HSN/RCM)
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs text-slate-300 mb-1">Line HSN/SAC Override</label>
                        <input
                          value={lineHsnCode}
                          onChange={(e) => setLineHsnCode(e.target.value)}
                          placeholder="e.g. 998314"
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white font-mono"
                        />
                      </div>

                      <div>
                        <label className="block text-xs text-slate-300 mb-1">Payment Terms (Days)</label>
                        <input
                          type="number"
                          value={paymentTermsDays}
                          onChange={(e) => setPaymentTermsDays(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white font-mono"
                        />
                      </div>

                      {showItemDescription && (
                        <div className="sm:col-span-2">
                          <label className="block text-xs text-slate-300 mb-1">
                            Item Line Description (Toggleable SAP Variant)
                          </label>
                          <input
                            value={itemDescription}
                            onChange={(e) => setItemDescription(e.target.value)}
                            placeholder="e.g. Office Coffee Supplies / Chair / Newspaper (overrides GL default HSN)"
                            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                          />
                        </div>
                      )}

                      {mlSuggestion && (
                        <div className="sm:col-span-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2.5 text-[11px] text-emerald-200">
                          <div className="font-semibold mb-1">
                            ML Suggestion (Suggest-Only — Human Confirmation Required):
                          </div>
                          <pre className="max-h-32 overflow-auto">
                            {JSON.stringify(mlSuggestion, null, 2)}
                          </pre>
                        </div>
                      )}

                      <div className="sm:col-span-2">
                        <label className="block text-xs text-slate-300 mb-1">Narration</label>
                        <input
                          value={narration}
                          onChange={(e) => setNarration(e.target.value)}
                          placeholder="Invoice / voucher narration"
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                        />
                      </div>

                      {/* Multi-Cloud BYOS Supporting Document Attachment */}
                      <div className="sm:col-span-2 rounded-xl border border-sky-500/30 bg-sky-500/5 p-3 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-sky-300 flex items-center gap-1.5">
                            <Cloud className="h-3.5 w-3.5" /> Attach Supporting Docs (N Files, Any Format — Customer BYOS)
                          </span>
                          <select
                            value={shareDocProvider}
                            onChange={(e) =>
                              setShareDocProvider(e.target.value as typeof shareDocProvider)
                            }
                            className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-white"
                          >
                            <option value="GOOGLE_DRIVE">Google Drive</option>
                            <option value="ONEDRIVE">Microsoft OneDrive</option>
                            <option value="DROPBOX">Dropbox</option>
                            <option value="SHARE_URL">Direct Shareable URL</option>
                          </select>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="file"
                            multiple
                            onChange={(e) => setUploadFiles(e.target.files)}
                            className="text-[11px] text-slate-300 file:mr-2 file:rounded file:border-0 file:bg-sky-500/20 file:px-2.5 file:py-1 file:text-sky-200"
                          />
                          <div className="flex gap-1.5">
                            <input
                              value={shareDocName}
                              onChange={(e) => setShareDocName(e.target.value)}
                              placeholder="Doc Name (e.g. Bill.pdf)"
                              className="w-1/2 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-white"
                            />
                            <input
                              value={shareDocUrl}
                              onChange={(e) => setShareDocUrl(e.target.value)}
                              placeholder="https://drive.google.com/..."
                              className="w-1/2 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-white"
                            />
                          </div>
                        </div>
                      </div>

                      <div className="sm:col-span-2">
                        <button
                          type="submit"
                          disabled={busy}
                          className="w-full rounded-lg bg-emerald-500 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400"
                        >
                          {busy ? "Posting ACID Journal..." : "Post Double-Entry Voucher"}
                        </button>
                      </div>
                    </form>
                  </div>
                  )}

                  {/* Posted Vouchers Register */}
                  <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
                    <h3 className="text-sm font-semibold text-white mb-2">
                      Daybook / Voucher Register ({data.workspace?.vouchers.length ?? 0})
                    </h3>
                    <div className="space-y-1.5 max-h-72 overflow-y-auto">
                      {(data.workspace?.vouchers ?? []).map((v) => (
                        <div
                          key={v.id}
                          className={`rounded-lg border px-3 py-2 text-xs flex items-center justify-between gap-2 ${
                            selectedVoucher?.id === v.id
                              ? "border-emerald-500/50 bg-emerald-500/10"
                              : "border-slate-800 bg-slate-950/60 hover:bg-slate-800/50"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedVoucher(v)}
                            className="flex-1 text-left"
                          >
                            <span className="font-mono text-emerald-300">{v.voucher_number}</span>{" "}
                            <span className="text-slate-400">({v.voucher_type})</span> —{" "}
                            <span className="text-white">{v.party_name || v.narration || "Voucher"}</span>
                          </button>
                          <div className="flex items-center gap-2">
                            {(v.voucher_type === "SALES" ||
                              v.voucher_type === "PURCHASE" ||
                              v.voucher_type === "JOURNAL") && (
                              <button
                                type="button"
                                onClick={() => {
                                  setVoucherEntityId(v.entity_id);
                                  setVoucherType(v.voucher_type as "SALES" | "PURCHASE" | "JOURNAL");
                                  setAlteringVoucher(v);
                                }}
                                className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/25"
                              >
                                Alter
                              </button>
                            )}
                            <span className="font-mono text-white">
                              ₹{Number(v.total_amount).toLocaleString("en-IN")}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Right Col: Side-Panel Live Document Preview & Attachment Metadata */}
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-4">
                  <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                    <FolderOpen className="h-4 w-4 text-sky-400" /> Side-Panel Document Vault
                  </h3>
                  {!selectedVoucher ? (
                    <p className="text-xs text-slate-400">
                      Select any voucher from the Daybook to inspect its cloud attachments.
                    </p>
                  ) : (
                    <>
                      <div className="rounded-lg bg-slate-950 border border-slate-800 p-3 text-xs space-y-1">
                        <div className="font-mono text-emerald-300">{selectedVoucher.voucher_number}</div>
                        <div className="text-slate-300">
                          Total: ₹{Number(selectedVoucher.total_amount).toLocaleString("en-IN")} | GST: ₹
                          {Number(selectedVoucher.gst_amount).toLocaleString("en-IN")}
                        </div>
                        {selectedVoucher.eway_bill_no && (
                          <div className="text-sky-300 font-mono">
                            EWB: {selectedVoucher.eway_bill_no}
                          </div>
                        )}
                        {selectedVoucher.irn_no && (
                          <div className="text-amber-300 font-mono truncate">
                            IRN: {selectedVoucher.irn_no}
                          </div>
                        )}
                      </div>

                      <div className="space-y-2">
                        <div className="text-xs font-medium text-slate-300">
                          Attached Metadata ({selectedAttachments.length})
                        </div>
                        {selectedAttachments.map((att) => (
                          <div
                            key={att.id}
                            className="rounded-lg border border-slate-800 bg-slate-950 p-2.5 text-xs space-y-1"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-medium text-white truncate">{att.file_name}</span>
                              <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">
                                {att.provider}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-400 truncate">
                              Folder: {att.folder_path}
                            </div>
                            <a
                              href={att.web_view_link}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-block text-[11px] text-emerald-400 hover:underline"
                            >
                              Open Live Cloud Preview →
                            </a>
                          </div>
                        ))}
                      </div>

                      <form onSubmit={handleAttachToSelected} className="space-y-2 pt-2 border-t border-slate-800">
                        <div className="text-xs font-medium text-slate-300">
                          Attach Additional Cloud Doc URL
                        </div>
                        <input
                          required
                          value={shareDocName}
                          onChange={(e) => setShareDocName(e.target.value)}
                          placeholder="File Name (PDF, XLSX, JPG...)"
                          className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                        />
                        <input
                          required
                          value={shareDocUrl}
                          onChange={(e) => setShareDocUrl(e.target.value)}
                          placeholder="https://drive.google.com/file/d/..."
                          className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                        />
                        <button
                          type="submit"
                          disabled={busy}
                          className="w-full rounded-lg bg-sky-500/20 border border-sky-500/40 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/30"
                        >
                          Verify & Link Metadata
                        </button>
                      </form>
                    </>
                  )}
                </div>
              </div>
            )}

            {activeTab === "entities" && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Unlimited Companies/Branches */}
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
                  <h2 className="text-base font-semibold text-white">
                    Level 2 — Unlimited Companies, Modular Features (Yes/No) &amp; Saved API Keys
                  </h2>
                  <div className="space-y-3">
                    {entities.map((ent) => (
                      <EntityModulesConfigCard
                        key={ent.id}
                        tenantId={data.activeTenant!.id}
                        entity={ent}
                        onSaved={() => reloadWorkspace()}
                        onNotify={setStatusBanner}
                        onError={setErrorBanner}
                      />
                    ))}
                  </div>

                  <form onSubmit={handleCreateEntity} className="pt-4 border-t border-slate-800 grid grid-cols-2 gap-3">
                    <div className="col-span-2 text-xs font-semibold text-emerald-300 flex items-center gap-1">
                      <Plus className="h-3.5 w-3.5" /> Add Another Company / Branch
                    </div>
                    <input
                      required
                      value={newCoCode}
                      onChange={(e) => setNewCoCode(e.target.value)}
                      placeholder="Code (IN02)"
                      className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                    />
                    <input
                      required
                      value={newCoName}
                      onChange={(e) => setNewCoName(e.target.value)}
                      placeholder="Company / Unit Name"
                      className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                    />
                    <input
                      value={newBranchName}
                      onChange={(e) => setNewBranchName(e.target.value)}
                      placeholder="Branch Location"
                      className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                    />
                    <select
                      value={newIsGst ? "YES" : "NO"}
                      onChange={(e) => setNewIsGst(e.target.value === "YES")}
                      className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                    >
                      <option value="YES">is_gst_registered: true</option>
                      <option value="NO">is_gst_registered: false</option>
                    </select>
                    {newIsGst && (
                      <input
                        value={newGstin}
                        onChange={(e) => setNewGstin(e.target.value)}
                        placeholder="GSTIN (15 chars)"
                        className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white uppercase"
                      />
                    )}
                    <input
                      value={newTan}
                      onChange={(e) => setNewTan(e.target.value)}
                      placeholder="TAN (for TDS/TCS)"
                      className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white uppercase"
                    />
                    <button
                      type="submit"
                      disabled={busy}
                      className="col-span-2 rounded-lg bg-emerald-500 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                    >
                      Create Entity & Seed SAP Chart of Accounts
                    </button>
                  </form>
                </div>

                {/* Level 3: RBAC + New Organization */}
                <div className="space-y-6">
                  <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
                    <h2 className="text-base font-semibold text-white">
                      Level 3 — Granular RBAC (Branch Operators & Auditors)
                    </h2>
                    <div className="space-y-2">
                      {(data.workspace?.members ?? []).map((m) => (
                        <div
                          key={m.id}
                          className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs flex items-center justify-between"
                        >
                          <div>
                            <div className="text-white">{m.user_email}</div>
                            <div className="text-[11px] text-slate-400">
                              Role: {m.role} • Delete: {m.can_delete_voucher ? "Yes" : "No"}
                            </div>
                          </div>
                          <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-emerald-300">
                            {m.entity_id ? "Branch Scoped" : "All Branches"}
                          </span>
                        </div>
                      ))}
                    </div>
                    <form onSubmit={handleAssignMember} className="pt-3 border-t border-slate-800 space-y-2.5">
                      <input
                        type="email"
                        required
                        value={memberEmail}
                        onChange={(e) => setMemberEmail(e.target.value)}
                        placeholder="Operator / Auditor Email"
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          value={memberRole}
                          onChange={(e) => setMemberRole(e.target.value as typeof memberRole)}
                          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                        >
                          <option value="BRANCH_MANAGER">Branch Manager</option>
                          <option value="DATA_ENTRY">Data Entry (No Delete)</option>
                          <option value="AUDITOR">External Auditor (Read-Only)</option>
                        </select>
                        <select
                          value={memberEntityId}
                          onChange={(e) => setMemberEntityId(e.target.value)}
                          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                        >
                          <option value="">All Branches</option>
                          {entities.map((e) => (
                            <option key={e.id} value={e.id}>
                              {e.company_code} — {e.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <label className="inline-flex items-center gap-2 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          checked={memberCanDelete}
                          onChange={(e) => setMemberCanDelete(e.target.checked)}
                        />
                        Allow Voucher Delete
                      </label>
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full rounded-lg bg-slate-800 border border-slate-700 py-2 text-xs font-medium text-white hover:bg-slate-700"
                      >
                        Assign RBAC Permission
                      </button>
                    </form>
                  </div>

                  {/* Add another isolated Organization */}
                  <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
                    <h3 className="text-sm font-semibold text-white mb-2">
                      Add Another Master Tenant / Client Organization
                    </h3>
                    <form onSubmit={handleCreateTenant} className="grid grid-cols-2 gap-2">
                      <input
                        required
                        value={orgName}
                        onChange={(e) => setOrgName(e.target.value)}
                        placeholder="New Client / Group Name"
                        className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                      />
                      <input
                        value={orgCode}
                        onChange={(e) => setOrgCode(e.target.value)}
                        placeholder="Client Code"
                        className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                      />
                      <button
                        type="submit"
                        disabled={busy}
                        className="rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950"
                      >
                        Create New Org
                      </button>
                    </form>
                  </div>
                </div>
              </div>
            )}

            {activeTab === "manufacturing" && data.activeTenant && currentVoucherEntity && (
              <ManufacturingPanel
                tenantId={data.activeTenant.id}
                entity={currentVoucherEntity}
                boms={data.workspace?.manufacturingBoms ?? []}
                orders={data.workspace?.manufacturingOrders ?? []}
                onRefresh={() => reloadWorkspace()}
                onNotify={setStatusBanner}
                onError={setErrorBanner}
              />
            )}

            {activeTab === "inventory" && data.activeTenant && (
              <InventoryPanel
                tenantId={data.activeTenant.id}
                entities={entities}
                items={data.workspace?.inventoryItems ?? []}
                movements={data.workspace?.inventoryMovements ?? []}
                onRefresh={() => reloadWorkspace()}
                onNotify={setStatusBanner}
                onError={setErrorBanner}
              />
            )}

            {activeTab === "parties" && data.activeTenant && (
              <PartiesAgingPanel
                tenantId={data.activeTenant.id}
                defaultEntityId={currentVoucherEntity?.id}
                parties={data.workspace?.partyProfiles ?? []}
                aging={data.financials?.aging}
                onRefresh={() => reloadWorkspace()}
                onNotify={setStatusBanner}
                onError={setErrorBanner}
              />
            )}

            {activeTab === "exceptions" && data.activeTenant && (
              <div className="space-y-6">
                <ExceptionsPanel exceptions={data.financials?.exceptions} />
                <BankSuspenseAndVerifierPanel
                  tenantId={data.activeTenant.id}
                  entities={entities}
                  accounts={data.workspace?.chartOfAccounts ?? []}
                  onRefresh={() => reloadWorkspace()}
                  onNotify={setStatusBanner}
                  onError={setErrorBanner}
                />
              </div>
            )}

            {activeTab === "ml" && <MlOrchestratorPanel />}

            {activeTab === "gst" && (
              <div className="space-y-6">
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
                  <h2 className="text-base font-semibold text-white">
                    Live GSTIN Verification (`gstinapi.in`)
                  </h2>
                  <p className="text-xs text-slate-400">
                    Powered by your configured `GSTIN_API_KEY`. Validates taxpayer legal name, trade name, and active status.
                  </p>
                  <form onSubmit={handleGstinLookup} className="flex gap-2">
                    <input
                      required
                      value={gstLookupInput}
                      onChange={(e) => setGstLookupInput(e.target.value)}
                      placeholder="Enter 15-char GSTIN (e.g. 00AAAAA0000A1ZT)"
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white uppercase font-mono"
                    />
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950"
                    >
                      Verify GSTIN
                    </button>
                  </form>
                  {gstLookupResult && (
                    <pre className="max-h-72 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-3 text-[11px] text-emerald-200">
                      {JSON.stringify(gstLookupResult, null, 2)}
                    </pre>
                  )}
                </div>

                <GspEwayConsole
                  entityId={currentVoucherEntity?.id}
                  savedEwaySummary={
                    currentVoucherEntity?.eway_username
                      ? `${currentVoucherEntity.eway_username}${currentVoucherEntity.eway_password_enc === "SAVED" ? " (Password Saved)" : ""}`
                      : undefined
                  }
                  onArchiveAuditPack={handleArchiveAuditPack}
                  lastS3Url={lastS3Url}
                />

                <Gstr9CompliancePanel compliance={data.financials?.gstCompliance} />
              </div>
            )}

            {activeTab === "statutory" && data.activeTenant && (
              <div className="space-y-6">
                <TdsFvuPanel tenantId={data.activeTenant.id} />
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
                  <h2 className="text-base font-semibold text-white flex items-center gap-2">
                    <Landmark className="h-4 w-4 text-amber-400" /> TDS / TCS Challan 281 Register
                  </h2>
                  {(data.workspace?.tdsChallans ?? []).length === 0 ? (
                    <p className="text-xs text-slate-400">
                      No TDS deductions yet. Enter a non-zero TDS rate in FB50 Voucher Entry to auto-populate Challan 281.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {(data.workspace?.tdsChallans ?? []).map((t) => (
                        <div
                          key={t.id}
                          className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs flex justify-between"
                        >
                          <div>
                            <div className="text-white font-medium">
                              Sec {t.section_code} — {t.deductee_name}
                            </div>
                            <div className="text-slate-400">PAN: {t.pan || "Pending"} • Status: {t.status}</div>
                          </div>
                          <div className="font-mono text-amber-300">
                            ₹{Number(t.tds_amount).toFixed(2)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
                  <h2 className="text-base font-semibold text-white">
                    Payroll & Statutory EPF / ESI Register
                  </h2>
                  {(data.workspace?.payrollRuns ?? []).length === 0 ? (
                    <p className="text-xs text-slate-400">
                      Post a PAYROLL voucher in FB50 to auto-compute EPF (12%+12%) and ESI (0.75%+3.25%).
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {(data.workspace?.payrollRuns ?? []).map((p) => (
                        <div
                          key={p.id}
                          className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs flex justify-between"
                        >
                          <div>
                            <div className="text-white font-medium">
                              {p.employee_name} ({p.month_label})
                            </div>
                            <div className="text-slate-400">
                              UAN: {p.uan_number || "—"} • EPF: ₹{p.epf_employee} • ESI: ₹{p.esi_employee}
                            </div>
                          </div>
                          <div className="font-mono text-emerald-300">
                            Net ₹{Number(p.net_pay).toFixed(2)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              </div>
            )}

            {activeTab === "byos" && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
                  <h2 className="text-base font-semibold text-white">
                    Customer Multi-Cloud BYOS Vault (Google Drive, OneDrive, Dropbox)
                  </h2>
                  <p className="text-xs text-slate-400">
                    Customer voucher attachments upload directly to the customer&apos;s own linked cloud drive (`/Accounting_Docs/FY_2026-27/&lt;Branch&gt;/`). Only metadata is saved in Lakebase Postgres.
                  </p>
                  <div className="space-y-2.5">
                    {byosProviders.map((p) => (
                      <div
                        key={p.provider}
                        className="rounded-lg border border-slate-800 bg-slate-950 p-3 flex items-center justify-between"
                      >
                        <div>
                          <div className="text-sm font-medium text-white">{p.label}</div>
                          <div className="text-[11px] text-slate-400">
                            OAuth Env: {p.oauthConfigured ? "Configured" : "Needs Client ID/Secret in .env.local"} •{" "}
                            Status: {p.connection?.status ?? "Not Linked"}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleConnectByos(p.provider)}
                          className="rounded-lg bg-sky-500/20 border border-sky-500/40 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/30"
                        >
                          {p.oauthConfigured ? "Connect OAuth" : "Configure Folder"}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-base font-semibold text-white">
                      Internal Neon Object Storage (`assets` Bucket)
                    </h2>
                    <button
                      type="button"
                      onClick={handleArchiveAuditPack}
                      disabled={busy}
                      className="rounded-lg bg-emerald-500/20 border border-emerald-500/40 px-3 py-1.5 text-xs text-emerald-200"
                    >
                      Save Snapshot to S3
                    </button>
                  </div>
                  <p className="text-xs text-slate-400">
                    Used for internal system exports, Audit Packs, and GSTR JSON snapshots via `@aws-sdk/client-s3` (`forcePathStyle: true`).
                  </p>
                  <div className="space-y-1.5 max-h-60 overflow-y-auto">
                    {s3Objects.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        No system snapshots archived yet. Click &ldquo;Save Snapshot to S3&rdquo; to test Object Storage end-to-end.
                      </p>
                    ) : (
                      s3Objects.map((o) => (
                        <div
                          key={o.key}
                          className="rounded border border-slate-800 bg-slate-950 px-3 py-2 text-xs flex justify-between"
                        >
                          <span className="font-mono text-emerald-300 truncate">{o.key}</span>
                          <span className="text-slate-400">{o.size} B</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}

            {activeTab === "ai" && (
              <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4 max-w-3xl">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-base font-semibold text-white flex items-center gap-2">
                      <Sparkles className="h-4 w-4 text-emerald-400" /> SAP FI/CO & GST AI Copilot (Neon AI Gateway)
                    </h2>
                    <p className="text-xs text-slate-400">
                      Catalog models discovered: {aiModelsInfo?.totalModels ?? 0} | Enabled:{" "}
                      {aiModelsInfo?.enabledCount ?? 0}
                    </p>
                  </div>
                </div>

                {aiModelsInfo?.billingWarning && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                    AI Gateway Billing Notice: <strong>{aiModelsInfo.billingWarning}</strong>. Add prepaid AI Gateway credits at{" "}
                    {aiModelsInfo.recoveryUrl ? (
                      <a
                        href={aiModelsInfo.recoveryUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="underline"
                      >
                        Neon Console Billing
                      </a>
                    ) : (
                      "Neon Console Billing"
                    )}{" "}
                    to unlock live model completions.
                  </div>
                )}

                <form onSubmit={handleAskAi} className="space-y-3">
                  <textarea
                    rows={3}
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 text-xs text-white"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950"
                  >
                    {busy ? "Querying Neon AI Gateway..." : "Ask AI Copilot"}
                  </button>
                </form>

                {aiAnswer && (
                  <div className="rounded-lg border border-slate-800 bg-slate-950 p-4 text-xs text-slate-200 whitespace-pre-wrap">
                    {aiAnswer}
                  </div>
                )}
              </div>
            )}

            {activeTab === "admin" && data.activeTenant && (
              <AdminControlPanel
                tenantId={data.activeTenant.id}
                onWorkspaceRefresh={() => reloadWorkspace()}
                onNotify={setStatusBanner}
                onError={setErrorBanner}
              />
            )}
          </main>
        </div>
      )}
    </div>
  );
}
