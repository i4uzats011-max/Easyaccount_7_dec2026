import { NextResponse, connection } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, entities, mlModelRegistry, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { askAccountingCopilotDetailed } from "@/lib/ai";
import { requireSessionUser } from "@/lib/auth/server";
import { computeBayesianSmoothedAccuracy } from "@/lib/ml-anti-overfit";
import { mutateMlRegistryJsonLocked } from "@/lib/ml-registry-upsert";
import {
  emptyItNoticeReplyMlState,
  emptyItPortalHubStore,
  generateItNoticeReplyDraft,
  round2,
  type ItChallanRecord,
  type ItNoticeFormType,
  type ItNoticeRecord,
  type ItNoticeReplyMlState,
  type ItNoticeStatus,
  type ItPortalHubStore,
  type ItReplyTone,
  type ItReturnTrackerRecord,
} from "@/lib/income-tax-portal-hub";

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IT_ML_KEY = "it_notice_reply_ml";
const VALID_FORMS = new Set<ItNoticeFormType>([
  "143(1)", "143(2)", "142(1)", "148A(b)", "148", "154", "156", "245", "270A", "271AAC", "TRACES_200A", "TDS_201", "OTHER",
]);
const VALID_TONES = new Set<ItReplyTone>(["CONCISE", "LEGAL_DETAILED", "RECTIFICATION_154"]);
const VALID_IT_STATUSES = new Set<ItNoticeStatus>(["OPEN", "IN_REVIEW", "REPLIED", "PAID_CHALLAN", "APPEAL_CIT", "CLOSED"]);
const VALID_IT_SOURCES = new Set<ItNoticeRecord["source"]>(["PORTAL_IMPORT", "MANUAL", "BOOKS_AUTO_RISK"]);
const VALID_IT_MINOR_HEADS = new Set<ItChallanRecord["minorHead"]>(["100_ADVANCE_TAX", "300_SELF_ASSESSMENT", "400_REGULAR_DEMAND", "200_TDS_PAYABLE", "400_TDS_DEMAND"]);
const VALID_IT_RETURN_FORMS = new Set<ItReturnTrackerRecord["formCode"]>(["ITR-1", "ITR-2", "ITR-3", "ITR-4", "ITR-5", "ITR-6", "ITR-7", "FORM-3CD", "24Q", "26Q", "27Q", "27EQ"]);
const VALID_IT_RETURN_STATUSES = new Set<ItReturnTrackerRecord["status"]>(["DRAFT", "FILED", "E_VERIFIED", "PROCESSED_143_1", "REFUND_ISSUED", "DEFECTIVE_139_9"]);

function hubKey(t: string, e: string) {
  return `it_portal_hub:${t}:${e}`;
}

function cleanStr(v: unknown, maxLen = 240): string {
  return String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, " ").trim().slice(0, maxLen);
}

function safeAmt(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) && n >= 0 ? round2(n) : 0;
}

function parseItStore(raw: string | null | undefined): ItPortalHubStore {
  if (!raw) return emptyItPortalHubStore();
  try {
    const p = JSON.parse(raw) as Partial<ItPortalHubStore>;
    return {
      notices: Array.isArray(p.notices) ? p.notices : [],
      challans: Array.isArray(p.challans) ? p.challans : [],
      returns: Array.isArray(p.returns) ? p.returns : [],
      aisImported: p.aisImported ?? null,
    };
  } catch {
    return emptyItPortalHubStore();
  }
}

function parseItMlState(raw: string | null | undefined): ItNoticeReplyMlState {
  if (!raw) return emptyItNoticeReplyMlState();
  try {
    const p = JSON.parse(raw) as Partial<ItNoticeReplyMlState>;
    return {
      version: Number(p.version || 1),
      totalSamples: Number(p.totalSamples || 0),
      updatedAt: typeof p.updatedAt === "string" ? p.updatedAt : new Date().toISOString(),
      byForm: p.byForm && typeof p.byForm === "object" ? p.byForm : {},
      precedents: p.precedents && typeof p.precedents === "object" ? p.precedents : {},
    };
  } catch {
    return emptyItNoticeReplyMlState();
  }
}

async function loadItStore(t: string, e: string): Promise<ItPortalHubStore> {
  const [row] = await db
    .select({ parameters_json: mlModelRegistry.parameters_json })
    .from(mlModelRegistry)
    .where(eq(mlModelRegistry.model_key, hubKey(t, e)))
    .limit(1);
  return parseItStore(row?.parameters_json);
}

async function mutateItStore<R>(
  t: string,
  e: string,
  fn: (store: ItPortalHubStore) => { next?: ItPortalHubStore; skipWrite?: boolean; result: R }
): Promise<R> {
  return mutateMlRegistryJsonLocked({
    modelKey: hubKey(t, e),
    tuningWindow: "IT_PORTAL_HUB_STATE",
    defaultAccuracyScore: "1.0000",
    parse: parseItStore,
    mutate: (cur) => {
      const out = fn(cur);
      const s = out.next;
      return {
        ...out,
        accuracyScore: "1.0000",
        samplesTrained: s ? s.notices.length + s.challans.length + s.returns.length : undefined,
      };
    },
  });
}

async function loadItMlState(): Promise<ItNoticeReplyMlState> {
  const [row] = await db
    .select({ parameters_json: mlModelRegistry.parameters_json })
    .from(mlModelRegistry)
    .where(eq(mlModelRegistry.model_key, IT_ML_KEY))
    .limit(1);
  return parseItMlState(row?.parameters_json);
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
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }

  const [ent] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
    .limit(1);
  if (!ent) return NextResponse.json({ error: "Entity not found in tenant" }, { status: 404 });

  const [store, mlState] = await Promise.all([loadItStore(tenantId, entityId), loadItMlState()]);
  return NextResponse.json({ ok: true, store, mlSamplesTrained: mlState.totalSamples });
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
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }

  const [ent] = await db
    .select({ id: entities.id, name: entities.name, pan_number: entities.pan_number, tan_number: entities.tan_number })
    .from(entities)
    .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
    .limit(1);
  if (!ent) return NextResponse.json({ error: "Entity not found in tenant" }, { status: 404 });

  const nowIso = new Date().toISOString();
  const todayIstIso = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

  if (body.action === "generate_reply") {
    const raw = (body.notice as Record<string, unknown> | undefined) ?? {};
    const rawForm = cleanStr(raw.formType, 20) as ItNoticeFormType;
    const formType = VALID_FORMS.has(rawForm) ? rawForm : "143(1)";
    const rawTone = cleanStr(body.tone, 24) as ItReplyTone;
    const tone = VALID_TONES.has(rawTone) ? rawTone : undefined;
    const mlState = await loadItMlState();
    const draft = generateItNoticeReplyDraft({
      entityName: ent.name,
      pan: ent.pan_number || "",
      tan: ent.tan_number || "",
      notice: {
        formType,
        din: cleanStr(raw.din, 48) || "DIN-DRAFT",
        assessmentYear: cleanStr(raw.assessmentYear, 16) || "2026-27",
        taxDemand: safeAmt(raw.taxDemand),
        interestDemand: safeAmt(raw.interestDemand),
        penaltyDemand: safeAmt(raw.penaltyDemand),
        dueDate: cleanStr(raw.dueDate, 12) || undefined,
        subject: cleanStr(raw.subject, 240),
      },
      tone,
      mlState,
      tenantId,
    });
    if (body.useLlm === true) {
      try {
        const llm = await askAccountingCopilotDetailed(
          `Polish this formal Indian Income Tax notice reply draft (${formType}). Preserve ALL rupee amounts, DIN, PAN, TAN, AY, and [Insert ...] placeholders verbatim. Never invent fake cases/dates.\n\n${draft.replyText}`,
          undefined,
          `Entity: ${ent.name} PAN:${ent.pan_number || ""}`
        );
        if (llm.providerUsed !== "offline_rule_engine" && llm.answer && llm.answer.length > 200) {
          draft.replyText = llm.answer.trim();
          draft.engineUsed = `IT_LOCAL_ML + ${llm.providerUsed.toUpperCase()} (${llm.modelUsed})`;
        }
      } catch {
        // fallback cleanly to deterministic ML draft
      }
    }
    return NextResponse.json({ ok: true, draft, mlSamplesTrained: mlState.totalSamples });
  }

  // All mutating actions require posting authority or MASTER_ADMIN
  if (!access.permissions.canPost && access.role !== "MASTER_ADMIN") {
    return NextResponse.json({ error: "RBAC: posting authority required" }, { status: 403 });
  }
  if (body.action === "delete_notice" && !access.permissions.canDelete && access.role !== "MASTER_ADMIN") {
    return NextResponse.json({ error: "RBAC: delete permission required" }, { status: 403 });
  }

  switch (body.action) {
    case "upsert_notice": {
      const rec = (body.notice as Record<string, unknown> | undefined) ?? {};
      const din = cleanStr(rec.din, 48);
      if (!din) return NextResponse.json({ error: "DIN / Notice Ref is required" }, { status: 400 });
      const rawForm = cleanStr(rec.formType, 20) as ItNoticeFormType;
      const safeForm: ItNoticeFormType = VALID_FORMS.has(rawForm) ? rawForm : "143(1)";
      const item: ItNoticeRecord = {
        id: cleanStr(rec.id, 64) || `itn_${crypto.randomUUID().slice(0, 8)}`,
        din,
        formType: safeForm,
        assessmentYear: cleanStr(rec.assessmentYear, 16) || "2026-27",
        issueDate: cleanStr(rec.issueDate, 12) || todayIstIso,
        dueDate: cleanStr(rec.dueDate, 12) || todayIstIso,
        taxDemand: safeAmt(rec.taxDemand),
        interestDemand: safeAmt(rec.interestDemand),
        penaltyDemand: safeAmt(rec.penaltyDemand),
        status: (VALID_IT_STATUSES.has(cleanStr(rec.status, 20) as ItNoticeStatus) ? cleanStr(rec.status, 20) : "OPEN") as ItNoticeStatus,
        subject: cleanStr(rec.subject, 240) || `${safeForm} Notice`,
        source: (VALID_IT_SOURCES.has(cleanStr(rec.source, 20) as ItNoticeRecord["source"]) ? cleanStr(rec.source, 20) : "MANUAL") as ItNoticeRecord["source"],
        updatedAt: nowIso,
      };
      const store = await mutateItStore(tenantId, entityId, (cur) => {
        const notices = [...cur.notices];
        const idx = notices.findIndex((n) => n.din.toUpperCase() === din.toUpperCase());
        if (idx >= 0) notices[idx] = { ...notices[idx], ...item, id: notices[idx].id };
        else notices.unshift(item);
        const next = { ...cur, notices: notices.slice(0, 200) };
        return { next, result: next };
      });
      return NextResponse.json({ ok: true, store });
    }
    case "delete_notice": {
      const targetId = cleanStr(body.id, 64);
      const store = await mutateItStore(tenantId, entityId, (cur) => {
        const next = { ...cur, notices: cur.notices.filter((n) => n.id !== targetId) };
        return { next, result: next };
      });
      return NextResponse.json({ ok: true, store });
    }
    case "save_reply_feedback": {
      const replyText = String(body.replyText || "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, " ").trim().slice(0, 12000);
      if (replyText.length < 20) return NextResponse.json({ error: "Reply text too short" }, { status: 400 });
      const rawForm = cleanStr(body.formType, 20) as ItNoticeFormType;
      const formType = VALID_FORMS.has(rawForm) ? rawForm : "143(1)";
      const rawTone = cleanStr(body.tone, 24) as ItReplyTone;
      const tone = VALID_TONES.has(rawTone) ? rawTone : "LEGAL_DETAILED";
      const outcome = body.outcome === "REPLIED" ? "REPLIED" : "DRAFT_SAVED";

      const nextMl = await mutateMlRegistryJsonLocked({
        modelKey: IT_ML_KEY,
        tuningWindow: "IT_NOTICE_REPLY_ONLINE_ML",
        defaultAccuracyScore: "0.7400",
        parse: parseItMlState,
        mutate: (cur) => {
          const prevForm = cur.byForm[formType] ?? { samples: 0, approved: 0, preferredTone: tone };
          const updated: ItNoticeReplyMlState = {
            version: cur.version + 1,
            totalSamples: cur.totalSamples + 1,
            updatedAt: nowIso,
            byForm: {
              ...cur.byForm,
              [formType]: { samples: prevForm.samples + 1, approved: prevForm.approved + (outcome === "REPLIED" ? 1 : 0), preferredTone: tone },
            },
            precedents: Object.fromEntries(
              Object.entries({
                ...cur.precedents,
                [`${tenantId}::${formType}::${cleanStr(body.subject, 36).toLowerCase().replace(/[^a-z0-9]+/g, "_") || "gen"}`]: {
                  formType,
                  keywordSig: cleanStr(body.subject, 120),
                  snippet: replyText.slice(0, 260),
                  outcome,
                  updatedAt: nowIso,
                },
              })
                .sort((a, b) => String(b[1]?.updatedAt || "").localeCompare(String(a[1]?.updatedAt || "")))
                .slice(0, 500)
            ),
          };
          const approvedSamples = Object.values(updated.byForm).reduce((sum, f) => sum + (Number(f?.approved) || 0), 0);
          return {
            next: updated,
            accuracyScore: computeBayesianSmoothedAccuracy(approvedSamples, updated.totalSamples, 0.72, 12, 0.96).toFixed(4),
            samplesTrained: updated.totalSamples,
            result: updated,
          };
        },
      });
      const nId = cleanStr(body.noticeId, 64);
      const store = await mutateItStore(tenantId, entityId, (cur) => {
        const idx = nId ? cur.notices.findIndex((n) => n.id === nId) : -1;
        if (idx < 0) return { skipWrite: true, result: cur };
        const notices = [...cur.notices];
        notices[idx] = {
          ...notices[idx],
          replyDraft: replyText,
          replyUpdatedAt: nowIso,
          status: outcome === "REPLIED" ? "REPLIED" : notices[idx].status,
          updatedAt: nowIso,
        };
        const next = { ...cur, notices };
        return { next, result: next };
      });
      return NextResponse.json({ ok: true, store, mlSamplesTrained: nextMl.totalSamples });
    }
    case "save_challan": {
      const rec = (body.challan as Record<string, unknown> | undefined) ?? {};
      const taxAmount = safeAmt(rec.taxAmount);
      const surcharge = safeAmt(rec.surcharge);
      const cess = safeAmt(rec.cess);
      const interest = safeAmt(rec.interest);
      const penalty = safeAmt(rec.penalty);
      const totalAmount = round2(taxAmount + surcharge + cess + interest + penalty);
      if (totalAmount <= 0) return NextResponse.json({ error: "Challan total must be > 0" }, { status: 400 });
      const ch: ItChallanRecord = {
        id: `itc_${crypto.randomUUID().slice(0, 8)}`,
        challanType: rec.challanType === "281" ? "281" : "280",
        minorHead: (VALID_IT_MINOR_HEADS.has(cleanStr(rec.minorHead, 30) as ItChallanRecord["minorHead"]) ? cleanStr(rec.minorHead, 30) : "100_ADVANCE_TAX") as ItChallanRecord["minorHead"],
        assessmentYear: cleanStr(rec.assessmentYear, 16) || "2026-27",
        sectionCode: cleanStr(rec.sectionCode, 16) || undefined,
        bsrCode: cleanStr(rec.bsrCode, 12) || undefined,
        challanSerial: cleanStr(rec.challanSerial, 16) || undefined,
        cin: cleanStr(rec.cin, 32) || undefined,
        taxAmount,
        surcharge,
        cess,
        interest,
        penalty,
        totalAmount,
        paymentDate: cleanStr(rec.paymentDate, 12) || todayIstIso,
        status: rec.status === "PAID" ? "PAID" : "DRAFT",
        createdAt: nowIso,
      };
      const store = await mutateItStore(tenantId, entityId, (cur) => {
        const next = { ...cur, challans: [ch, ...cur.challans].slice(0, 200) };
        return { next, result: next };
      });
      return NextResponse.json({ ok: true, store });
    }
    case "save_return": {
      const rec = (body.returnRec as Record<string, unknown> | undefined) ?? {};
      const r: ItReturnTrackerRecord = {
        id: `itr_${crypto.randomUUID().slice(0, 8)}`,
        formCode: (VALID_IT_RETURN_FORMS.has(cleanStr(rec.formCode, 16) as ItReturnTrackerRecord["formCode"]) ? cleanStr(rec.formCode, 16) : "ITR-6") as ItReturnTrackerRecord["formCode"],
        assessmentYear: cleanStr(rec.assessmentYear, 16) || "2026-27",
        ackNo: cleanStr(rec.ackNo, 32) || undefined,
        filedDate: cleanStr(rec.filedDate, 12) || undefined,
        status: (VALID_IT_RETURN_STATUSES.has(cleanStr(rec.status, 24) as ItReturnTrackerRecord["status"]) ? cleanStr(rec.status, 24) : "DRAFT") as ItReturnTrackerRecord["status"],
        refundClaimed: safeAmt(rec.refundClaimed),
        createdAt: nowIso,
      };
      const store = await mutateItStore(tenantId, entityId, (cur) => {
        const next = { ...cur, returns: [r, ...cur.returns].slice(0, 100) };
        return { next, result: next };
      });
      return NextResponse.json({ ok: true, store });
    }
    case "save_ais_summary": {
      const aisImported = {
        totalIncomeReported: safeAmt(body.totalIncomeReported),
        totalTdsCredit: safeAmt(body.totalTdsCredit),
        sourceLabel: cleanStr(body.sourceLabel, 60) || "AIS/26AS",
        importedAt: nowIso,
      };
      const store = await mutateItStore(tenantId, entityId, (cur) => {
        const next = { ...cur, aisImported };
        return { next, result: next };
      });
      return NextResponse.json({ ok: true, store });
    }
    default: {
      // Touch unused vouchers import check cleanly via lightweight count when requested
      if (body.action === "health_check") {
        const rows = await db
          .select({ id: vouchers.id })
          .from(vouchers)
          .where(and(eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)))
          .limit(1);
        return NextResponse.json({ ok: true, hasVouchers: rows.length > 0 });
      }
      return NextResponse.json({ error: `Unsupported action: ${body.action}` }, { status: 400 });
    }
  }
}
