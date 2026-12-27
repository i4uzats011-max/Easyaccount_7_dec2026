import { NextResponse, connection } from "next/server";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import {
  ALL_LEARNABLE_DOC_TYPES,
  loadDocumentLearnerState,
  recordDocumentFeedbackSample,
  retrainDocumentLearnerFromArchives,
  type LearnableDocType,
} from "@/lib/document-learning-ml";

/**
 * Self-Improving 21-Category Document & Voucher ML API
 * Covers: Sales, Purchase, Journal, Bank, Debit/Credit Note, PO, Purchase Requisition,
 * Stock Register, Stock Journal, BOM, Manufacturing Journal, Stock Transfer,
 * Trading, Service, General Adjustment, Statutory Adjustment, Capital, Expense, Payroll, Inter-Branch.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await ensureErpSchemaReady();
  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || undefined;
  if (tenantId) {
    if (!UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const state = await loadDocumentLearnerState(tenantId);
  return NextResponse.json({
    ok: true,
    modelKey: "document_extraction_learner",
    supportedDocTypes: ALL_LEARNABLE_DOC_TYPES,
    version: state.version,
    totalSamples: state.totalSamples,
    learnedLayoutRulesCount: Object.keys(state.layoutRules).length,
    byDocType: state.byDocType,
    updatedAt: state.updatedAt,
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await ensureErpSchemaReady();
  const body = (await request.json().catch(() => null)) as {
    action?: "feedback" | "retrain";
    tenantId?: string;
    docType?: LearnableDocType;
    layoutKey?: string;
    rawText?: string;
    predicted?: Record<string, unknown>;
    confirmed?: Record<string, unknown>;
  } | null;

  if (!body) return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });

  if (body.action === "retrain") {
    if (!body.tenantId || !UUID_RE.test(body.tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
    const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (!access.permissions.canCreate && access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "Write permission required to retrain document learner." }, { status: 403 });
    }
    const result = await retrainDocumentLearnerFromArchives(body.tenantId);
    return NextResponse.json({
      ok: true,
      trainedCount: result.trainedCount,
      version: result.state.version,
      totalSamples: result.state.totalSamples,
      byDocType: result.state.byDocType,
    });
  }

  if (!body.docType || !ALL_LEARNABLE_DOC_TYPES.includes(body.docType)) {
    return NextResponse.json({ error: "Valid docType required" }, { status: 400 });
  }
  if (!body.tenantId || !UUID_RE.test(body.tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required to submit extraction feedback." }, { status: 400 });
  }
  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access || (!access.permissions.canCreate && access.role !== "MASTER_ADMIN")) {
    return NextResponse.json({ error: "Write permission required to submit extraction feedback." }, { status: 403 });
  }
  const updated = await recordDocumentFeedbackSample({
    tenantId: body.tenantId,
    docType: body.docType,
    layoutKey: String(body.layoutKey || ""),
    rawText: String(body.rawText || ""),
    predicted: (body.predicted || {}) as {
      invoiceNo?: string;
      partyName?: string;
      partyGstin?: string;
      invoiceDate?: string;
      grandTotal?: number;
      voucherType?: string;
    },
    confirmed: (body.confirmed || {}) as {
      invoiceNo?: string;
      partyName?: string;
      partyGstin?: string;
      invoiceDate?: string;
      grandTotal?: number;
      voucherType?: string;
      vehicleNo?: string;
      items?: Array<{ itemName: string; hsnCode?: string }>;
    },
  });

  return NextResponse.json({
    ok: true,
    version: updated.version,
    totalSamples: updated.totalSamples,
    learnedLayoutRulesCount: Object.keys(updated.layoutRules).length,
    byDocType: updated.byDocType,
  });
}
