import { NextResponse, connection } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { db, entities, mlModelRegistry } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import {
  emptyPortalHubStore,
  parseGstElectronicLedgerPayload,
  sumMinorHead,
  round2,
  type GstChallanRecord,
  type GstDrc03Record,
  type GstElectronicLedgerType,
  type GstMonthlyPortalSnapshot,
  type GstNoticeRecord,
  type GstPmt09TransferRecord,
  type GstPortalHubStore,
  type GstRefundClaimRecord,
  type GstReversalStatementEntry,
} from "@/lib/gst-portal-hub";

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_NOTICE_FORMS = new Set(["ASMT-10", "DRC-01", "DRC-01A", "DRC-01B", "DRC-01C", "DRC-07", "REG-17", "ADT-01", "RFD-08", "SCN", "OTHER"]);
const VALID_NOTICE_STATUSES = new Set(["OPEN", "IN_REVIEW", "REPLIED", "PAID_DRC03", "CLOSED"]);
const VALID_NOTICE_SOURCES = new Set(["PORTAL_API", "MANUAL", "BOOKS_AUTO_RISK"]);
const VALID_CHALLAN_REASONS = new Set(["ANY_OTHER", "QRMP_MONTHLY", "DEMAND", "DRC_03"]);
const VALID_CHALLAN_MODES = new Set(["EPAYMENT", "NEFT_RTGS", "OTC"]);
const VALID_CHALLAN_STATUSES = new Set(["DRAFT", "CPIN_GENERATED", "PAID", "EXPIRED"]);
const VALID_MAJORS = new Set(["IGST", "CGST", "SGST", "CESS"]);
const VALID_MINORS = new Set(["tax", "interest", "penalty", "fee", "other"]);
const VALID_DRC03_CAUSES = new Set(["VOLUNTARY", "SCN", "AUDIT", "INVESTIGATION", "SEC_73", "SEC_74", "SEC_74A", "ANNUAL_RETURN", "DRC_01B", "DRC_01C"]);
const VALID_DRC03_MODES = new Set(["CASH_LEDGER", "CREDIT_LEDGER", "MIXED"]);
const VALID_REFUND_CATS = new Set(["EXPWOP", "EXPWP", "IDS", "EXCESS_CASH", "DEEMED_EXPORT", "SEZ_WOP", "SEZ_WP", "ASSESSMENT_ORDER", "OTHER"]);
const VALID_REFUND_STATUSES = new Set(["DRAFT", "ARN_GENERATED", "RFD-02_ACK", "RFD-03_DEFICIENCY", "RFD-04_PROVISIONAL", "RFD-06_SANCTIONED", "RFD-05_CREDITED", "REJECTED"]);
const VALID_REVERSAL_TYPES = new Set(["REVERSAL_TABLE_4B2", "RULE_37_180D", "RULE_42_43", "RECLAIM_TABLE_4D1"]);
function pickEnum<T extends string>(allowed: Set<string>, raw: unknown, fallback: T): T {
  const s = cleanStr(raw, 32);
  return (allowed.has(s) ? s : fallback) as T;
}

function hubKey(tenantId: string, entityId: string) {
  return `gst_portal_hub:${tenantId}:${entityId}`;
}

async function loadHubStoreTx(
  tx: Pick<typeof db, "select">,
  tenantId: string,
  entityId: string
): Promise<GstPortalHubStore> {
  const [row] = await tx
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
      ledgerSnapshots: Array.isArray(parsed.ledgerSnapshots) ? parsed.ledgerSnapshots : [],
      ledgerEntries: Array.isArray(parsed.ledgerEntries) ? parsed.ledgerEntries : [],
      lastGspSyncAt: typeof parsed.lastGspSyncAt === "string" ? parsed.lastGspSyncAt : undefined,
    };
  } catch {
    return emptyPortalHubStore();
  }
}

async function loadHubStore(tenantId: string, entityId: string): Promise<GstPortalHubStore> {
  return loadHubStoreTx(db, tenantId, entityId);
}

async function withLockedGstHubStore<T>(
  tenantId: string,
  entityId: string,
  fn: (store: GstPortalHubStore, save: (next: GstPortalHubStore) => Promise<void>) => Promise<T>
): Promise<T> {
  const key = hubKey(tenantId, entityId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
    const store = await loadHubStoreTx(tx, tenantId, entityId);
    const save = async (next: GstPortalHubStore) => {
      const totalRecords =
        next.notices.length +
        next.challans.length +
        next.pmt09Transfers.length +
        next.drc03Payments.length +
        next.refunds.length +
        next.reversals.length;
      const [existing] = await tx
        .select({ id: mlModelRegistry.id, version: mlModelRegistry.version })
        .from(mlModelRegistry)
        .where(eq(mlModelRegistry.model_key, key))
        .limit(1);
      if (existing) {
        await tx
          .update(mlModelRegistry)
          .set({
            version: Number(existing.version || 1) + 1,
            parameters_json: JSON.stringify(next),
            accuracy_score: "1.0000",
            samples_trained: totalRecords,
            last_tuned_at: new Date(),
          })
          .where(eq(mlModelRegistry.id, existing.id));
      } else {
        await tx.insert(mlModelRegistry).values({
          model_key: key,
          version: 1,
          parameters_json: JSON.stringify(next),
          accuracy_score: "1.0000",
          samples_trained: totalRecords,
          last_tuned_at: new Date(),
          tuning_window: "GST_PORTAL_HUB_STATE",
        });
      }
    };
    return fn(store, save);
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
  if (
    (body.action === "delete_notice" || body.action === "delete_challan" || body.action === "delete_refund") &&
    !access.permissions.canDelete &&
    access.role !== "MASTER_ADMIN"
  ) {
    return NextResponse.json({ error: "RBAC: delete permission required to remove GST Portal Hub records" }, { status: 403 });
  }

  const [ent] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
    .limit(1);
  if (!ent) return NextResponse.json({ error: "Entity not found in tenant" }, { status: 404 });

  const nowIso = new Date().toISOString();
  const todayIstIso = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

  return withLockedGstHubStore(tenantId, entityId, async (store, saveHubStoreTx) => {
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
        formType: pickEnum<GstNoticeRecord["formType"]>(VALID_NOTICE_FORMS, rec.formType, "ASMT-10"),
        section: cleanStr(rec.section, 40) || undefined,
        period: cleanStr(rec.period, 20) || "",
        issueDate: cleanStr(rec.issueDate, 12) || todayIstIso,
        dueDate: cleanStr(rec.dueDate, 12) || todayIstIso,
        taxDemand: safeAmt(rec.taxDemand),
        interestDemand: safeAmt(rec.interestDemand),
        penaltyDemand: safeAmt(rec.penaltyDemand),
        status: pickEnum<GstNoticeRecord["status"]>(VALID_NOTICE_STATUSES, rec.status, "OPEN"),
        replyForm: cleanStr(rec.replyForm, 20) || undefined,
        replyArn: cleanStr(rec.replyArn, 32) || undefined,
        subject: cleanStr(rec.subject, 240) || `${cleanStr(rec.formType, 20)} Notice`,
        notes: cleanStr(rec.notes, 800) || undefined,
        source: pickEnum<GstNoticeRecord["source"]>(VALID_NOTICE_SOURCES, rec.source, "MANUAL"),
        updatedAt: nowIso,
      };
      const idx = store.notices.findIndex((n) => n.id === id || n.refNo.toUpperCase() === refNo.toUpperCase());
      if (idx >= 0) store.notices[idx] = { ...store.notices[idx], ...item, id: store.notices[idx].id };
      else store.notices.unshift(item);
      store.notices = store.notices.slice(0, 300);
      await saveHubStoreTx(store);
      return NextResponse.json({ ok: true, store });
    }

    case "delete_notice": {
      const id = cleanStr(body.id, 64);
      store.notices = store.notices.filter((n) => n.id !== id);
      await saveHubStoreTx(store);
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
        reason: pickEnum<GstChallanRecord["reason"]>(VALID_CHALLAN_REASONS, rec.reason, "ANY_OTHER"),
        paymentMode: pickEnum<GstChallanRecord["paymentMode"]>(VALID_CHALLAN_MODES, rec.paymentMode, "EPAYMENT"),
        retPeriod: cleanStr(rec.retPeriod, 12),
        igst,
        cgst,
        sgst,
        cess,
        totalAmount,
        status: pickEnum<GstChallanRecord["status"]>(VALID_CHALLAN_STATUSES, rec.status, "DRAFT"),
        createdAt: nowIso,
        expiryDate: cleanStr(rec.expiryDate, 12) || undefined,
        notes: cleanStr(rec.notes, 400) || undefined,
      };
      const idx = store.challans.findIndex((c) => c.id === id);
      if (idx >= 0) store.challans[idx] = item;
      else store.challans.unshift(item);
      store.challans = store.challans.slice(0, 200);
      await saveHubStoreTx(store);
      return NextResponse.json({ ok: true, store, savedChallan: item });
    }

    case "delete_challan": {
      store.challans = store.challans.filter((c) => c.id !== cleanStr(body.id, 64));
      await saveHubStoreTx(store);
      return NextResponse.json({ ok: true, store });
    }

    case "save_pmt09": {
      const rec = (body.transfer as Record<string, unknown> | undefined) ?? {};
      const amount = safeAmt(rec.amount);
      if (amount <= 0) return NextResponse.json({ error: "PMT-09 transfer amount must be > 0" }, { status: 400 });
      const fromMajor = pickEnum<GstPmt09TransferRecord["fromMajor"]>(VALID_MAJORS, rec.fromMajor, "CGST");
      const fromMinor = pickEnum<GstPmt09TransferRecord["fromMinor"]>(VALID_MINORS, rec.fromMinor, "tax");
      const toMajor = pickEnum<GstPmt09TransferRecord["toMajor"]>(VALID_MAJORS, rec.toMajor, "IGST");
      const toMinor = pickEnum<GstPmt09TransferRecord["toMinor"]>(VALID_MINORS, rec.toMinor, "tax");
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
      await saveHubStoreTx(store);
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
        cause: pickEnum<GstDrc03Record["cause"]>(VALID_DRC03_CAUSES, rec.cause, "VOLUNTARY"),
        linkedNoticeRef: cleanStr(rec.linkedNoticeRef, 64) || undefined,
        periodFrom: cleanStr(rec.periodFrom, 12) || todayIstIso,
        periodTo: cleanStr(rec.periodTo, 12) || todayIstIso,
        payMode: pickEnum<GstDrc03Record["payMode"]>(VALID_DRC03_MODES, rec.payMode, "CASH_LEDGER"),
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
      await saveHubStoreTx(store);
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
        category: pickEnum<GstRefundClaimRecord["category"]>(VALID_REFUND_CATS, rec.category, "EXPWOP"),
        periodFrom: cleanStr(rec.periodFrom, 12) || todayIstIso,
        periodTo: cleanStr(rec.periodTo, 12) || todayIstIso,
        claimedIgst,
        claimedCgst,
        claimedSgst,
        claimedCess,
        totalClaimed,
        bankAccountNo: cleanStr(rec.bankAccountNo, 34) || undefined,
        bankIfsc: cleanStr(rec.bankIfsc, 16).toUpperCase() || undefined,
        undertakingAccepted: true,
        status: pickEnum<GstRefundClaimRecord["status"]>(VALID_REFUND_STATUSES, rec.status, "DRAFT"),
        portalStatusNote: cleanStr(rec.portalStatusNote, 240) || undefined,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const idx = store.refunds.findIndex((r) => r.id === id);
      if (idx >= 0) store.refunds[idx] = { ...store.refunds[idx], ...item, createdAt: store.refunds[idx].createdAt };
      else store.refunds.unshift(item);
      store.refunds = store.refunds.slice(0, 150);
      await saveHubStoreTx(store);
      return NextResponse.json({ ok: true, store, savedRefund: item });
    }

    case "update_refund_status": {
      const id = cleanStr(body.id, 64);
      const target = store.refunds.find((r) => r.id === id);
      if (!target) return NextResponse.json({ error: "Refund claim not found" }, { status: 404 });
      if (body.arn !== undefined) target.arn = cleanStr(body.arn, 32) || target.arn;
      if (body.status) {
        const nextStatus = cleanStr(body.status, 24);
        if (!VALID_REFUND_STATUSES.has(nextStatus)) {
          return NextResponse.json({ error: `Invalid refund status: ${nextStatus}` }, { status: 400 });
        }
        target.status = nextStatus as GstRefundClaimRecord["status"];
      }
      if (body.portalStatusNote !== undefined) target.portalStatusNote = cleanStr(body.portalStatusNote, 240);
      target.lastCheckedAt = nowIso;
      target.updatedAt = nowIso;
      await saveHubStoreTx(store);
      return NextResponse.json({ ok: true, store });
    }

    case "delete_refund": {
      store.refunds = store.refunds.filter((r) => r.id !== cleanStr(body.id, 64));
      await saveHubStoreTx(store);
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
        entryType: pickEnum<GstReversalStatementEntry["entryType"]>(VALID_REVERSAL_TYPES, rec.entryType, "REVERSAL_TABLE_4B2"),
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
      await saveHubStoreTx(store);
      return NextResponse.json({ ok: true, store });
    }

    case "save_ledger_snapshot": {
      const rec = (body.snapshot as Record<string, unknown> | undefined) ?? {};
      const period = cleanStr(rec.period, 10).replace(/\D/g, "");
      if (!/^\d{6}$/.test(period)) {
        return NextResponse.json({ error: "Snapshot period must be MMYYYY" }, { status: 400 });
      }
      const mkHead = (raw: unknown) => {
        const h = (raw as Record<string, unknown> | undefined) ?? {};
        return {
          igst: safeAmt(h.igst),
          cgst: safeAmt(h.cgst),
          sgst: safeAmt(h.sgst),
          cess: safeAmt(h.cess),
        };
      };
      const snaps = Array.isArray(store.ledgerSnapshots) ? [...store.ledgerSnapshots] : [];
      const idx = snaps.findIndex((s) => s.period === period);
      const prev = idx >= 0 ? snaps[idx] : undefined;
      const snap: GstMonthlyPortalSnapshot = {
        period,
        credit: mkHead(rec.credit),
        cash: mkHead(rec.cash),
        liability: mkHead(rec.liability),
        reversal: prev?.reversal,
        rcm: prev?.rcm,
        entriesCount: prev?.entriesCount,
        portalSource: pickEnum<GstMonthlyPortalSnapshot["portalSource"]>(
          new Set(["MANUAL", "GSTR1_2B_JSON", "GSP_API", "PORTAL_LEDGER_FILE"]),
          rec.portalSource,
          "MANUAL"
        ),
        notes: cleanStr(rec.notes, 200) || undefined,
        savedAt: nowIso,
      };
      if (idx >= 0) snaps[idx] = snap;
      else snaps.unshift(snap);
      snaps.sort((a, b) => (b.period.slice(2) + b.period.slice(0, 2)).localeCompare(a.period.slice(2) + a.period.slice(0, 2)));
      store.ledgerSnapshots = snaps.slice(0, 120);
      await saveHubStoreTx(store);
      return NextResponse.json({ ok: true, store, savedSnapshot: snap });
    }

    case "delete_ledger_snapshot": {
      const period = cleanStr(body.period, 10).replace(/\D/g, "");
      store.ledgerSnapshots = (store.ledgerSnapshots ?? []).filter((s) => s.period !== period);
      await saveHubStoreTx(store);
      return NextResponse.json({ ok: true, store });
    }

    case "import_electronic_ledger": {
      const allowedTypes = new Set<GstElectronicLedgerType>(["CREDIT", "CASH", "LIABILITY", "REVERSAL", "RCM"]);
      const rawType = cleanStr(body.ledgerType, 16).toUpperCase() as GstElectronicLedgerType;
      if (!allowedTypes.has(rawType)) {
        return NextResponse.json({ error: "ledgerType must be CREDIT, CASH, LIABILITY, REVERSAL, or RCM" }, { status: 400 });
      }
      const fallbackPeriod = cleanStr(body.period, 10).replace(/\D/g, "") || "";
      const rawText = typeof body.fileText === "string" ? body.fileText : "";
      const sourceFile = cleanStr(body.fileName, 120);
      if (!rawText.trim()) {
        return NextResponse.json({ error: "Empty ledger file content." }, { status: 400 });
      }
      if (rawText.length > 5 * 1024 * 1024) {
        return NextResponse.json({ error: "Ledger file exceeds 5 MB limit." }, { status: 413 });
      }
      const parsed = parseGstElectronicLedgerPayload(rawType, rawText, fallbackPeriod, sourceFile);
      const targetPeriod = /^\d{6}$/.test(fallbackPeriod) ? fallbackPeriod : parsed.detectedPeriod;
      if (parsed.entries.length === 0) {
        return NextResponse.json(
          { error: `No valid ${rawType} ledger rows/balances found in ${sourceFile || "file"}. Upload GSTN Portal CSV or JSON.` },
          { status: 400 }
        );
      }

      // Replace only this (ledgerType, targetPeriod) entries; preserve all other ledgers/periods intact!
      const existingEntries = Array.isArray(store.ledgerEntries) ? store.ledgerEntries : [];
      const keptEntries = existingEntries.filter(
        (e) => !(e.ledgerType === rawType && e.period === targetPeriod)
      );
      const stampedEntries = parsed.entries.map((e, i) => ({
        ...e,
        id: `ledg_${rawType.toLowerCase()}_${targetPeriod}_${i}`,
        period: e.period || targetPeriod,
      }));
      store.ledgerEntries = [...stampedEntries, ...keptEntries].slice(0, 2000);

      const snaps = Array.isArray(store.ledgerSnapshots) ? [...store.ledgerSnapshots] : [];
      const emptyHead = { igst: 0, cgst: 0, sgst: 0, cess: 0 };
      const idx = snaps.findIndex((s) => s.period === targetPeriod);
      const baseSnap: GstMonthlyPortalSnapshot =
        idx >= 0
          ? { ...snaps[idx] }
          : {
              period: targetPeriod,
              credit: emptyHead,
              cash: emptyHead,
              liability: emptyHead,
              portalSource: "PORTAL_LEDGER_FILE",
              savedAt: nowIso,
            };

      if (rawType === "CREDIT") baseSnap.credit = parsed.summaryMatrix;
      else if (rawType === "CASH") baseSnap.cash = parsed.summaryMatrix;
      else if (rawType === "LIABILITY") baseSnap.liability = parsed.summaryMatrix;
      else if (rawType === "REVERSAL") baseSnap.reversal = parsed.summaryMatrix;
      else if (rawType === "RCM") baseSnap.rcm = parsed.summaryMatrix;
      baseSnap.entriesCount = stampedEntries.length;
      baseSnap.portalSource = "PORTAL_LEDGER_FILE";
      baseSnap.savedAt = nowIso;

      if (idx >= 0) snaps[idx] = baseSnap;
      else snaps.unshift(baseSnap);
      snaps.sort((a, b) => (b.period.slice(2) + b.period.slice(0, 2)).localeCompare(a.period.slice(2) + a.period.slice(0, 2)));
      store.ledgerSnapshots = snaps.slice(0, 120);

      await saveHubStoreTx(store);
      return NextResponse.json({
        ok: true,
        ledgerType: rawType,
        period: targetPeriod,
        importedCount: stampedEntries.length,
        summaryMatrix: parsed.summaryMatrix,
        store,
      });
    }

    case "delete_electronic_ledger_period": {
      const rawType = cleanStr(body.ledgerType, 16).toUpperCase();
      const targetPeriod = cleanStr(body.period, 10).replace(/\D/g, "");
      store.ledgerEntries = (store.ledgerEntries ?? []).filter(
        (e) => !(e.ledgerType === rawType && e.period === targetPeriod)
      );
      const snaps = Array.isArray(store.ledgerSnapshots) ? [...store.ledgerSnapshots] : [];
      const idx = snaps.findIndex((s) => s.period === targetPeriod);
      if (idx >= 0) {
        const emptyHead = { igst: 0, cgst: 0, sgst: 0, cess: 0 };
        if (rawType === "CREDIT") snaps[idx] = { ...snaps[idx], credit: emptyHead };
        else if (rawType === "CASH") snaps[idx] = { ...snaps[idx], cash: emptyHead };
        else if (rawType === "LIABILITY") snaps[idx] = { ...snaps[idx], liability: emptyHead };
        else if (rawType === "REVERSAL") snaps[idx] = { ...snaps[idx], reversal: emptyHead };
        else if (rawType === "RCM") snaps[idx] = { ...snaps[idx], rcm: emptyHead };
        store.ledgerSnapshots = snaps;
      }
      await saveHubStoreTx(store);
      return NextResponse.json({ ok: true, store });
    }

    default:
      return NextResponse.json({ error: `Unsupported portal-hub action: ${body.action}` }, { status: 400 });
  }
  });
}
