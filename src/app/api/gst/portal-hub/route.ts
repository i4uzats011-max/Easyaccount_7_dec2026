import { NextResponse, connection } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, entities, mlModelRegistry } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { upsertMlRegistryLocked } from "@/lib/ml-registry-upsert";
import {
  emptyPortalHubStore,
  sumMinorHead,
  round2,
  type GstChallanRecord,
  type GstDrc03Record,
  type GstNoticeRecord,
  type GstPmt09TransferRecord,
  type GstPortalHubStore,
  type GstRefundClaimRecord,
  type GstReversalStatementEntry,
} from "@/lib/gst-portal-hub";

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hubKey(tenantId: string, entityId: string) {
  return `gst_portal_hub:${tenantId}:${entityId}`;
}

async function loadHubStore(tenantId: string, entityId: string): Promise<GstPortalHubStore> {
  const [row] = await db
    .select({ parameters_json: mlModelRegistry.parameters_json })
    .from(mlModelRegistry)
    .where(eq(mlModelRegistry.model_key, hubKey(tenantId, entityId)))
    .limit(1);
  if (!row?.parameters_json) return emptyPortalHubStore();
  try {
    const parsed = JSON.parse(row.parameters_json) as Partial<GstPortalHubStore>;
    return {
      notices: Array.isArray(parsed.notices) ? parsed.notices : [],
      challans: Array.isArray(parsed.challans) ? parsed.challans : [],
      pmt09Transfers: Array.isArray(parsed.pmt09Transfers) ? parsed.pmt09Transfers : [],
      drc03Payments: Array.isArray(parsed.drc03Payments) ? parsed.drc03Payments : [],
      refunds: Array.isArray(parsed.refunds) ? parsed.refunds : [],
      reversals: Array.isArray(parsed.reversals) ? parsed.reversals : [],
      lastGspSyncAt: typeof parsed.lastGspSyncAt === "string" ? parsed.lastGspSyncAt : undefined,
    };
  } catch {
    return emptyPortalHubStore();
  }
}

async function saveHubStore(tenantId: string, entityId: string, store: GstPortalHubStore) {
  const totalRecords =
    store.notices.length +
    store.challans.length +
    store.pmt09Transfers.length +
    store.drc03Payments.length +
    store.refunds.length +
    store.reversals.length;
  await upsertMlRegistryLocked({
    modelKey: hubKey(tenantId, entityId),
    parametersJson: JSON.stringify(store),
    accuracyScore: "1.0000",
    samplesTrained: totalRecords,
    tuningWindow: "GST_PORTAL_HUB_STATE",
  });
}

function cleanStr(v: unknown, maxLen = 200): string {
  return String(v ?? "").replace(/[\u0000-\u001F\u007F]+/g, " ").trim().slice(0, maxLen);
}

function safeAmt(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) && n >= 0 ? round2(n) : 0;
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const entityId = url.searchParams.get("entityId") || "";
  if (!UUID_RX.test(tenantId) || !UUID_RX.test(entityId)) {
    return NextResponse.json({ error: "Valid UUID tenantId and entityId required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && access.permissions.entityId !== entityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }

  const [ent] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
    .limit(1);
  if (!ent) return NextResponse.json({ error: "Entity not found in tenant" }, { status: 404 });

  const store = await loadHubStore(tenantId, entityId);
  return NextResponse.json({ ok: true, tenantId, entityId, store });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.action !== "string") {
    return NextResponse.json({ error: "action is required" }, { status: 400 });
  }

  const tenantId = String(body.tenantId || "");
  const entityId = String(body.entityId || "");
  if (!UUID_RX.test(tenantId) || !UUID_RX.test(entityId)) {
    return NextResponse.json({ error: "Valid UUID tenantId and entityId required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && access.permissions.entityId !== entityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  if (!access.permissions.canPost && access.role !== "MASTER_ADMIN") {
    return NextResponse.json({ error: "RBAC: posting authority required to modify GST Portal Hub records" }, { status: 403 });
  }

  const [ent] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
    .limit(1);
  if (!ent) return NextResponse.json({ error: "Entity not found in tenant" }, { status: 404 });

  const store = await loadHubStore(tenantId, entityId);
  const nowIso = new Date().toISOString();

  switch (body.action) {
    case "upsert_notice": {
      const rec = (body.notice as Record<string, unknown> | undefined) ?? {};
      const refNo = cleanStr(rec.refNo, 64);
      if (!refNo) return NextResponse.json({ error: "Notice Reference No is required" }, { status: 400 });
      const id = cleanStr(rec.id, 64) || `ntc_${crypto.randomUUID().slice(0, 8)}`;
      const item: GstNoticeRecord = {
        id,
        refNo,
        din: cleanStr(rec.din, 48) || undefined,
        formType: (cleanStr(rec.formType, 20) || "ASMT-10") as GstNoticeRecord["formType"],
        section: cleanStr(rec.section, 40) || undefined,
        period: cleanStr(rec.period, 20) || "",
        issueDate: cleanStr(rec.issueDate, 12) || nowIso.slice(0, 10),
        dueDate: cleanStr(rec.dueDate, 12) || nowIso.slice(0, 10),
        taxDemand: safeAmt(rec.taxDemand),
        interestDemand: safeAmt(rec.interestDemand),
        penaltyDemand: safeAmt(rec.penaltyDemand),
        status: (cleanStr(rec.status, 20) || "OPEN") as GstNoticeRecord["status"],
        replyForm: cleanStr(rec.replyForm, 20) || undefined,
        replyArn: cleanStr(rec.replyArn, 32) || undefined,
        subject: cleanStr(rec.subject, 240) || `${cleanStr(rec.formType, 20)} Notice`,
        notes: cleanStr(rec.notes, 800) || undefined,
        source: (cleanStr(rec.source, 20) || "MANUAL") as GstNoticeRecord["source"],
        updatedAt: nowIso,
      };
      const idx = store.notices.findIndex((n) => n.id === id || n.refNo.toUpperCase() === refNo.toUpperCase());
      if (idx >= 0) store.notices[idx] = { ...store.notices[idx], ...item, id: store.notices[idx].id };
      else store.notices.unshift(item);
      store.notices = store.notices.slice(0, 300);
      await saveHubStore(tenantId, entityId, store);
      return NextResponse.json({ ok: true, store });
    }

    case "delete_notice": {
      const id = cleanStr(body.id, 64);
      store.notices = store.notices.filter((n) => n.id !== id);
      await saveHubStore(tenantId, entityId, store);
      return NextResponse.json({ ok: true, store });
    }

    case "save_challan": {
      const rec = (body.challan as Record<string, unknown> | undefined) ?? {};
      const mkMinor = (raw: unknown) => {
        const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        return {
          tax: safeAmt(o.tax),
          interest: safeAmt(o.interest),
          penalty: safeAmt(o.penalty),
          fee: safeAmt(o.fee),
          other: safeAmt(o.other),
        };
      };
      const igst = mkMinor(rec.igst);
      const cgst = mkMinor(rec.cgst);
      const sgst = mkMinor(rec.sgst);
      const cess = mkMinor(rec.cess);
      const totalAmount = round2(sumMinorHead(igst) + sumMinorHead(cgst) + sumMinorHead(sgst) + sumMinorHead(cess));
      if (totalAmount <= 0) return NextResponse.json({ error: "Challan total amount must be > 0" }, { status: 400 });
      const id = cleanStr(rec.id, 64) || `ch_${crypto.randomUUID().slice(0, 8)}`;
      const item: GstChallanRecord = {
        id,
        cpin: cleanStr(rec.cpin, 24) || undefined,
        cin: cleanStr(rec.cin, 32) || undefined,
        challanType: "PMT-06",
        reason: (cleanStr(rec.reason, 20) || "ANY_OTHER") as GstChallanRecord["reason"],
        paymentMode: (cleanStr(rec.paymentMode, 20) || "EPAYMENT") as GstChallanRecord["paymentMode"],
        retPeriod: cleanStr(rec.retPeriod, 12),
        igst,
        cgst,
        sgst,
        cess,
        totalAmount,
        status: (cleanStr(rec.status, 20) || "DRAFT") as GstChallanRecord["status"],
        createdAt: nowIso,
        expiryDate: cleanStr(rec.expiryDate, 12) || undefined,
        notes: cleanStr(rec.notes, 400) || undefined,
      };
      const idx = store.challans.findIndex((c) => c.id === id);
      if (idx >= 0) store.challans[idx] = item;
      else store.challans.unshift(item);
      store.challans = store.challans.slice(0, 200);
      await saveHubStore(tenantId, entityId, store);
      return NextResponse.json({ ok: true, store, savedChallan: item });
    }

    case "delete_challan": {
      store.challans = store.challans.filter((c) => c.id !== cleanStr(body.id, 64));
      await saveHubStore(tenantId, entityId, store);
      return NextResponse.json({ ok: true, store });
    }

    case "save_pmt09": {
      const rec = (body.transfer as Record<string, unknown> | undefined) ?? {};
      const amount = safeAmt(rec.amount);
      if (amount <= 0) return NextResponse.json({ error: "PMT-09 transfer amount must be > 0" }, { status: 400 });
      const fromMajor = (cleanStr(rec.fromMajor, 10) || "CGST") as GstPmt09TransferRecord["fromMajor"];
      const fromMinor = (cleanStr(rec.fromMinor, 12) || "tax") as GstPmt09TransferRecord["fromMinor"];
      const toMajor = (cleanStr(rec.toMajor, 10) || "IGST") as GstPmt09TransferRecord["toMajor"];
      const toMinor = (cleanStr(rec.toMinor, 12) || "tax") as GstPmt09TransferRecord["toMinor"];
      if (fromMajor === toMajor && fromMinor === toMinor) {
        return NextResponse.json({ error: "Source and destination heads must be different for PMT-09" }, { status: 400 });
      }
      const item: GstPmt09TransferRecord = {
        id: `pmt09_${crypto.randomUUID().slice(0, 8)}`,
        arn: cleanStr(rec.arn, 32) || undefined,
        fromMajor,
        fromMinor,
        toMajor,
        toMinor,
        amount,
        reason: cleanStr(rec.reason, 240) || undefined,
        status: "DRAFT",
        createdAt: nowIso,
      };
      store.pmt09Transfers.unshift(item);
      store.pmt09Transfers = store.pmt09Transfers.slice(0, 150);
      await saveHubStore(tenantId, entityId, store);
      return NextResponse.json({ ok: true, store, savedTransfer: item });
    }

    case "save_drc03": {
      const rec = (body.drc03 as Record<string, unknown> | undefined) ?? {};
      const mkHead = (raw: unknown) => {
        const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        return { igst: safeAmt(o.igst), cgst: safeAmt(o.cgst), sgst: safeAmt(o.sgst), cess: safeAmt(o.cess) };
      };
      const taxAmount = mkHead(rec.taxAmount);
      const interestAmount = mkHead(rec.interestAmount);
      const penaltyAmount = mkHead(rec.penaltyAmount);
      const totalAmount = round2(
        taxAmount.igst + taxAmount.cgst + taxAmount.sgst + taxAmount.cess +
        interestAmount.igst + interestAmount.cgst + interestAmount.sgst + interestAmount.cess +
        penaltyAmount.igst + penaltyAmount.cgst + penaltyAmount.sgst + penaltyAmount.cess
      );
      if (totalAmount <= 0) return NextResponse.json({ error: "DRC-03 total payment must be > 0" }, { status: 400 });
      const item: GstDrc03Record = {
        id: `drc03_${crypto.randomUUID().slice(0, 8)}`,
        arn: cleanStr(rec.arn, 32) || undefined,
        cause: (cleanStr(rec.cause, 20) || "VOLUNTARY") as GstDrc03Record["cause"],
        linkedNoticeRef: cleanStr(rec.linkedNoticeRef, 64) || undefined,
        periodFrom: cleanStr(rec.periodFrom, 12) || nowIso.slice(0, 10),
        periodTo: cleanStr(rec.periodTo, 12) || nowIso.slice(0, 10),
        payMode: (cleanStr(rec.payMode, 16) || "CASH_LEDGER") as GstDrc03Record["payMode"],
        taxAmount,
        interestAmount,
        penaltyAmount,
        totalAmount,
        status: "DRAFT",
        createdAt: nowIso,
        remarks: cleanStr(rec.remarks, 400) || undefined,
      };
      store.drc03Payments.unshift(item);
      store.drc03Payments = store.drc03Payments.slice(0, 150);
      await saveHubStore(tenantId, entityId, store);
      return NextResponse.json({ ok: true, store, savedDrc03: item });
    }

    case "save_refund": {
      const rec = (body.refund as Record<string, unknown> | undefined) ?? {};
      const claimedIgst = safeAmt(rec.claimedIgst);
      const claimedCgst = safeAmt(rec.claimedCgst);
      const claimedSgst = safeAmt(rec.claimedSgst);
      const claimedCess = safeAmt(rec.claimedCess);
      const totalClaimed = round2(claimedIgst + claimedCgst + claimedSgst + claimedCess);
      if (totalClaimed <= 0) return NextResponse.json({ error: "Total refund claim must be > 0" }, { status: 400 });
      if (!rec.undertakingAccepted) {
        return NextResponse.json({ error: "Accept the GST Rule 89 undertaking declaration before saving RFD-01" }, { status: 400 });
      }
      const id = cleanStr(rec.id, 64) || `rfd_${crypto.randomUUID().slice(0, 8)}`;
      const item: GstRefundClaimRecord = {
        id,
        arn: cleanStr(rec.arn, 32) || undefined,
        category: (cleanStr(rec.category, 24) || "EXPWOP") as GstRefundClaimRecord["category"],
        periodFrom: cleanStr(rec.periodFrom, 12) || nowIso.slice(0, 10),
        periodTo: cleanStr(rec.periodTo, 12) || nowIso.slice(0, 10),
        claimedIgst,
        claimedCgst,
        claimedSgst,
        claimedCess,
        totalClaimed,
        bankAccountNo: cleanStr(rec.bankAccountNo, 34) || undefined,
        bankIfsc: cleanStr(rec.bankIfsc, 16).toUpperCase() || undefined,
        undertakingAccepted: true,
        status: (cleanStr(rec.status, 24) || "DRAFT") as GstRefundClaimRecord["status"],
        portalStatusNote: cleanStr(rec.portalStatusNote, 240) || undefined,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const idx = store.refunds.findIndex((r) => r.id === id);
      if (idx >= 0) store.refunds[idx] = { ...store.refunds[idx], ...item, createdAt: store.refunds[idx].createdAt };
      else store.refunds.unshift(item);
      store.refunds = store.refunds.slice(0, 150);
      await saveHubStore(tenantId, entityId, store);
      return NextResponse.json({ ok: true, store, savedRefund: item });
    }

    case "update_refund_status": {
      const id = cleanStr(body.id, 64);
      const target = store.refunds.find((r) => r.id === id);
      if (!target) return NextResponse.json({ error: "Refund claim not found" }, { status: 404 });
      if (body.arn !== undefined) target.arn = cleanStr(body.arn, 32) || target.arn;
      if (body.status) target.status = cleanStr(body.status, 24) as GstRefundClaimRecord["status"];
      if (body.portalStatusNote !== undefined) target.portalStatusNote = cleanStr(body.portalStatusNote, 240);
      target.lastCheckedAt = nowIso;
      target.updatedAt = nowIso;
      await saveHubStore(tenantId, entityId, store);
      return NextResponse.json({ ok: true, store });
    }

    case "delete_refund": {
      store.refunds = store.refunds.filter((r) => r.id !== cleanStr(body.id, 64));
      await saveHubStore(tenantId, entityId, store);
      return NextResponse.json({ ok: true, store });
    }

    case "save_reversal": {
      const rec = (body.entry as Record<string, unknown> | undefined) ?? {};
      const igst = safeAmt(rec.igst);
      const cgst = safeAmt(rec.cgst);
      const sgst = safeAmt(rec.sgst);
      const cess = safeAmt(rec.cess);
      const total = round2(igst + cgst + sgst + cess);
      if (total <= 0) return NextResponse.json({ error: "Reversal/Reclaim total must be > 0" }, { status: 400 });
      const item: GstReversalStatementEntry = {
        id: `rev_${crypto.randomUUID().slice(0, 8)}`,
        period: cleanStr(rec.period, 12) || "",
        entryType: (cleanStr(rec.entryType, 24) || "REVERSAL_TABLE_4B2") as GstReversalStatementEntry["entryType"],
        igst,
        cgst,
        sgst,
        cess,
        total,
        reason: cleanStr(rec.reason, 240) || "Credit Reversal / Reclaim Statement adjustment",
        createdAt: nowIso,
      };
      store.reversals.unshift(item);
      store.reversals = store.reversals.slice(0, 300);
      await saveHubStore(tenantId, entityId, store);
      return NextResponse.json({ ok: true, store });
    }

    default:
      return NextResponse.json({ error: `Unsupported portal-hub action: ${body.action}` }, { status: 400 });
  }
}
