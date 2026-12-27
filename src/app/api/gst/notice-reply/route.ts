import { NextResponse, connection } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { db, entities, mlModelRegistry, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { askAccountingCopilotDetailed } from "@/lib/ai";
import { requireSessionUser } from "@/lib/auth/server";
import {
  round2,
  scanBooksForNoticeRisks,
  type GstNoticeFormType,
  type GstNoticeStatus,
  type GstPortalHubStore,
} from "@/lib/gst-portal-hub";
import {
  GST_NOTICE_REPLY_MODEL_KEY,
  applyNoticeReplyFeedback,
  buildNoticeReplyLlmPrompt,
  emptyNoticeReplyMlState,
  generateGstNoticeReplyDraft,
  type GstNoticeReplyMlState,
  type NoticeReplyBooksContext,
  type NoticeReplyTone,
} from "@/lib/gst-notice-reply-ml";
import { mutateMlRegistryJsonLocked } from "@/lib/ml-registry-upsert";

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_FORMS = new Set<GstNoticeFormType>([
  "ASMT-10", "DRC-01", "DRC-01A", "DRC-01B", "DRC-01C", "DRC-07", "REG-17", "ADT-01", "RFD-08", "SCN", "OTHER",
]);
const VALID_TONES = new Set<NoticeReplyTone>(["CONCISE", "LEGAL_DETAILED", "WITHOUT_PREJUDICE_DRC03"]);

function hubKey(tenantId: string, entityId: string) {
  return `gst_portal_hub:${tenantId}:${entityId}`;
}

function cleanStr(v: unknown, maxLen = 240): string {
  return String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, " ").trim().slice(0, maxLen);
}

function parseMlState(raw: string | null | undefined): GstNoticeReplyMlState {
  if (!raw) return emptyNoticeReplyMlState();
  try {
    const parsed = JSON.parse(raw) as Partial<GstNoticeReplyMlState>;
    return {
      version: Number(parsed.version || 1),
      totalSamples: Number(parsed.totalSamples || 0),
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
      byForm: parsed.byForm && typeof parsed.byForm === "object" ? parsed.byForm : {},
      precedents: parsed.precedents && typeof parsed.precedents === "object" ? parsed.precedents : {},
    };
  } catch {
    return emptyNoticeReplyMlState();
  }
}

async function loadMlState(): Promise<GstNoticeReplyMlState> {
  const [row] = await db
    .select({ parameters_json: mlModelRegistry.parameters_json })
    .from(mlModelRegistry)
    .where(eq(mlModelRegistry.model_key, GST_NOTICE_REPLY_MODEL_KEY))
    .limit(1);
  return parseMlState(row?.parameters_json);
}

async function buildBooksContext(tenantId: string, entityId: string, period: string): Promise<NoticeReplyBooksContext> {
  const [rows, dnDirRes] = await Promise.all([
    db
      .select({
        id: vouchers.id,
        voucher_number: vouchers.voucher_number,
        voucher_type: vouchers.voucher_type,
        posting_date: vouchers.posting_date,
        gst_amount: vouchers.gst_amount,
        igst_amount: vouchers.igst_amount,
        cgst_amount: vouchers.cgst_amount,
        sgst_amount: vouchers.sgst_amount,
        total_amount: vouchers.total_amount,
        party_gstin: vouchers.party_gstin,
        eway_bill_no: vouchers.eway_bill_no,
        payment_status: vouchers.payment_status,
        is_rcm: vouchers.is_rcm,
        is_import: vouchers.is_import,
        is_eligible_for_itc: vouchers.is_eligible_for_itc,
        status: vouchers.status,
      })
      .from(vouchers)
      .where(and(eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId), eq(vouchers.status, "POSTED"))),
    db
      .execute(sql`
        SELECT v.id,
          CASE
            WHEN COALESCE(SUM(CASE WHEN coa.account_group = 'REVENUE' THEN jl.credit ELSE 0 END), 0) > 0 THEN 'OUTWARD'
            WHEN COALESCE(SUM(CASE WHEN coa.account_group = 'EXPENSE' THEN jl.credit ELSE 0 END), 0) > 0 THEN 'INWARD'
            ELSE 'OTHER'
          END AS dir
        FROM vouchers v
        INNER JOIN journal_lines jl ON jl.voucher_id = v.id
        INNER JOIN chart_of_accounts coa ON coa.id = jl.account_id
        WHERE v.tenant_id = ${tenantId}::uuid
          AND v.entity_id = ${entityId}::uuid
          AND v.status = 'POSTED'
          AND v.voucher_type = 'DEBIT_NOTE'
        GROUP BY v.id
      `)
      .catch(() => ({ rows: [] })),
  ]);
  const dnDirMap = new Map<string, string>(
    ((dnDirRes.rows ?? []) as Array<{ id: string; dir: string }>).map((r) => [String(r.id), String(r.dir)])
  );

  const mm = /^\d{6}$/.test(period) ? period.slice(0, 2) : "";
  const yyyy = /^\d{6}$/.test(period) ? period.slice(2, 6) : "";
  const periodFiltered = mm && yyyy ? rows.filter((v) => v.posting_date.startsWith(`${yyyy}-${mm}`)) : [];
  const active = periodFiltered.length > 0 ? periodFiltered : rows;

  let salesCount = 0;
  let purchaseCount = 0;
  let outputTaxTotal = 0;
  let itcClaimedTotal = 0;
  let rcmTaxTotal = 0;
  for (const v of active) {
    const g = round2(Number(v.gst_amount || 0) || Number(v.igst_amount || 0) + Number(v.cgst_amount || 0) + Number(v.sgst_amount || 0));
    if (v.voucher_type === "SALES") {
      salesCount++;
      outputTaxTotal += g;
    } else if (v.voucher_type === "CREDIT_NOTE") {
      outputTaxTotal -= g;
    } else if (v.voucher_type === "DEBIT_NOTE") {
      const dir = dnDirMap.get(v.id);
      if (dir === "OUTWARD") outputTaxTotal += g;
      else if (dir === "INWARD" && v.is_eligible_for_itc !== false) itcClaimedTotal -= g;
    } else if (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") {
      purchaseCount++;
      if (v.is_rcm) rcmTaxTotal += g;
      if (v.is_eligible_for_itc !== false) itcClaimedTotal += g;
    }
  }

  const risks = scanBooksForNoticeRisks(active);
  return {
    salesCount,
    purchaseCount,
    outputTaxTotal: round2(Math.max(0, outputTaxTotal)),
    itcClaimedTotal: round2(Math.max(0, itcClaimedTotal)),
    rcmTaxTotal: round2(rcmTaxTotal),
    ewbMissingCount: risks.filter((r) => r.summary.includes("Rule 138")).length,
    invalidGstinCount: risks.filter((r) => r.summary.includes("Invalid GSTIN")).length,
    unpaid180dCount: risks.filter((r) => r.summary.includes("Rule 37")).length,
    periodMatched: periodFiltered.length > 0,
  };
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  if (!UUID_RX.test(tenantId)) return NextResponse.json({ error: "Valid UUID tenantId required" }, { status: 400 });
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const state = await loadMlState();
  const tenantPrecedents = Object.keys(state.precedents).filter((k) => k.startsWith(`${tenantId}::`)).length;
  return NextResponse.json({
    ok: true,
    modelKey: GST_NOTICE_REPLY_MODEL_KEY,
    version: state.version,
    totalSamples: state.totalSamples,
    tenantPrecedents,
    byForm: state.byForm,
    updatedAt: state.updatedAt,
  });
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

  const [ent] = await db
    .select({ id: entities.id, name: entities.name, gstin: entities.gstin, address: entities.address })
    .from(entities)
    .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
    .limit(1);
  if (!ent) return NextResponse.json({ error: "Entity not found in tenant" }, { status: 404 });

  if (body.action === "generate_reply") {
    const rawNotice = (body.notice as Record<string, unknown> | undefined) ?? {};
    const rawForm = cleanStr(rawNotice.formType, 20).toUpperCase() as GstNoticeFormType;
    const formType: GstNoticeFormType = VALID_FORMS.has(rawForm) ? rawForm : "ASMT-10";
    const rawTone = cleanStr(body.tone, 32).toUpperCase() as NoticeReplyTone;
    const tone: NoticeReplyTone | undefined = VALID_TONES.has(rawTone) ? rawTone : undefined;
    const period = cleanStr(rawNotice.period, 12);

    const [mlState, books] = await Promise.all([
      loadMlState(),
      buildBooksContext(tenantId, entityId, period),
    ]);

    const draft = generateGstNoticeReplyDraft({
      entityName: ent.name,
      entityGstin: ent.gstin || "",
      entityAddress: ent.address || "",
      notice: {
        formType,
        refNo: cleanStr(rawNotice.refNo, 64) || "NOTICE-DRAFT",
        din: cleanStr(rawNotice.din, 48) || undefined,
        period,
        issueDate: cleanStr(rawNotice.issueDate, 12) || undefined,
        dueDate: cleanStr(rawNotice.dueDate, 12) || undefined,
        taxDemand: Number.isFinite(Number(rawNotice.taxDemand)) ? Math.max(0, round2(Number(rawNotice.taxDemand))) : 0,
        interestDemand: Number.isFinite(Number(rawNotice.interestDemand)) ? Math.max(0, round2(Number(rawNotice.interestDemand))) : 0,
        penaltyDemand: Number.isFinite(Number(rawNotice.penaltyDemand)) ? Math.max(0, round2(Number(rawNotice.penaltyDemand))) : 0,
        subject: cleanStr(rawNotice.subject, 240),
        notes: cleanStr(rawNotice.notes, 800),
      },
      tone,
      books,
      mlState,
      tenantId,
    });

    if (body.useLlm === true) {
      try {
        const llmRes = await askAccountingCopilotDetailed(
          buildNoticeReplyLlmPrompt(draft),
          undefined,
          `Entity: ${ent.name} (${ent.gstin || "No GSTIN"}) | Notice: ${formType} ${cleanStr(rawNotice.refNo, 64)}`
        );
        if (llmRes.providerUsed !== "offline_rule_engine" && llmRes.answer && llmRes.answer.length > 200) {
          draft.replyText = llmRes.answer.trim();
          draft.engineUsed = `LOCAL_ML + ${llmRes.providerUsed.toUpperCase()} (${llmRes.modelUsed})`;
        }
      } catch {
        // Gracefully keep deterministic ML draft if Ollama is busy/offline
      }
    }

    return NextResponse.json({
      ok: true,
      draft,
      booksContext: books,
      mlSamplesTrained: mlState.totalSamples,
    });
  }

  if (body.action === "save_feedback") {
    if (!access.permissions.canPost && access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "RBAC: posting authority required to save notice reply & train ML" }, { status: 403 });
    }
    const rawForm = cleanStr(body.formType, 20).toUpperCase() as GstNoticeFormType;
    const formType: GstNoticeFormType = VALID_FORMS.has(rawForm) ? rawForm : "ASMT-10";
    const rawTone = cleanStr(body.tone, 32).toUpperCase() as NoticeReplyTone;
    const toneUsed: NoticeReplyTone = VALID_TONES.has(rawTone) ? rawTone : "LEGAL_DETAILED";
    const outcome =
      body.outcome === "REPLIED" || body.outcome === "CLOSED_FAVORABLE" ? body.outcome : "DRAFT_SAVED";
    const replyText = String(body.replyText || "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, " ").trim().slice(0, 12000);
    if (replyText.length < 20) {
      return NextResponse.json({ error: "Reply text must be at least 20 characters" }, { status: 400 });
    }

    const learnedSnippet = cleanStr(body.learnedSnippet, 320) || replyText.slice(0, 260);
    const updatedMl = await mutateMlRegistryJsonLocked({
      modelKey: GST_NOTICE_REPLY_MODEL_KEY,
      tuningWindow: "GST_NOTICE_REPLY_ONLINE_ML",
      defaultAccuracyScore: "0.7200",
      parse: parseMlState,
      mutate: (currentMl) => {
        const nextMl = applyNoticeReplyFeedback(currentMl, {
          tenantId,
          formType,
          subject: cleanStr(body.subject, 240),
          learnedSnippet,
          toneUsed,
          outcome,
        });
        const acc =
          nextMl.totalSamples > 0
            ? Math.min(0.98, 0.72 + Math.min(0.24, nextMl.totalSamples * 0.01)).toFixed(4)
            : "0.7200";
        return {
          next: nextMl,
          accuracyScore: acc,
          samplesTrained: nextMl.totalSamples,
          result: nextMl,
        };
      },
    });

    // Optionally persist reply draft right onto the notice record inside gst_portal_hub
    let updatedStore: GstPortalHubStore | null = null;
    const noticeId = cleanStr(body.noticeId, 64);
    const replyForm = cleanStr(body.replyForm, 32);
    if (noticeId) {
      updatedStore = await mutateMlRegistryJsonLocked({
        modelKey: hubKey(tenantId, entityId),
        tuningWindow: "GST_PORTAL_HUB_STATE",
        defaultAccuracyScore: "1.0000",
        parse: (raw): GstPortalHubStore | null => {
          if (!raw) return null;
          try {
            return JSON.parse(raw) as GstPortalHubStore;
          } catch {
            return null;
          }
        },
        mutate: (store) => {
          if (!store || !Array.isArray(store.notices)) {
            return { skipWrite: true, result: null };
          }
          const idx = store.notices.findIndex((n) => n.id === noticeId);
          if (idx < 0) {
            return { skipWrite: true, result: null };
          }
          const nextStatus: GstNoticeStatus =
            outcome === "REPLIED" ? "REPLIED" : outcome === "CLOSED_FAVORABLE" ? "CLOSED" : store.notices[idx].status;
          store.notices[idx] = {
            ...store.notices[idx],
            replyForm: replyForm || store.notices[idx].replyForm,
            replyDraft: replyText,
            replyUpdatedAt: new Date().toISOString(),
            status: nextStatus,
            updatedAt: new Date().toISOString(),
          };
          const totalRecords =
            store.notices.length +
            (store.challans?.length || 0) +
            (store.pmt09Transfers?.length || 0) +
            (store.drc03Payments?.length || 0) +
            (store.refunds?.length || 0) +
            (store.reversals?.length || 0);
          return {
            next: store,
            accuracyScore: "1.0000",
            samplesTrained: totalRecords,
            result: store,
          };
        },
      });
    }

    return NextResponse.json({
      ok: true,
      mlVersion: updatedMl.version,
      mlSamplesTrained: updatedMl.totalSamples,
      store: updatedStore && updatedStore.notices.length > 0 ? updatedStore : undefined,
    });
  }

  return NextResponse.json({ error: `Unsupported action: ${body.action}` }, { status: 400 });
}
