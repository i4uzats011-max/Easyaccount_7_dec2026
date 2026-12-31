import { NextResponse, connection } from "next/server";
import { and, desc, eq, gte, lte, ne } from "drizzle-orm";
import { z } from "zod";
import { db, mlModelRegistry, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import {
  DEFAULT_DUPLICATE_ML_WEIGHTS,
  extractDuplicateFeatures,
  predictDuplicateProbability,
  scoreCandidateAgainstPeers,
  trainDuplicateEntryMlModel,
  type DuplicateMlModelState,
  type DuplicateMlWeights,
  type LabeledDuplicatePair,
} from "@/lib/duplicate-entry-ml";
import { upsertMlRegistryLocked } from "@/lib/ml-registry-upsert";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function modelKeyForTenant(tenantId: string) {
  return `duplicate_entry_ml:${tenantId}`;
}

interface StoredDuplicateModel {
  state?: DuplicateMlModelState;
  labels?: LabeledDuplicatePair[];
}

async function loadModel(tenantId: string): Promise<{ state: DuplicateMlModelState | null; labels: LabeledDuplicatePair[]; version: number }> {
  const [row] = await db
    .select({
      version: mlModelRegistry.version,
      parameters_json: mlModelRegistry.parameters_json,
      parameters_jsonb: mlModelRegistry.parameters_jsonb,
    })
    .from(mlModelRegistry)
    .where(eq(mlModelRegistry.model_key, modelKeyForTenant(tenantId)))
    .limit(1);
  if (!row) return { state: null, labels: [], version: 0 };
  let parsed: StoredDuplicateModel = {};
  if (row.parameters_jsonb && typeof row.parameters_jsonb === "object") {
    parsed = row.parameters_jsonb as StoredDuplicateModel;
  } else if (row.parameters_json) {
    try {
      parsed = JSON.parse(row.parameters_json) as StoredDuplicateModel;
    } catch {
      parsed = {};
    }
  }
  return {
    state: parsed.state ?? null,
    labels: Array.isArray(parsed.labels) ? parsed.labels : [],
    version: Number(row.version || 0),
  };
}

/**
 * GET /api/ml/duplicate-detector?tenantId=...&entityId=...&voucherType=PURCHASE&limit=300
 * Runs the L2-regularized ML duplicate-entry model across live posted vouchers (read-only!).
 */
export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const entityId = url.searchParams.get("entityId") || "";
  const voucherTypeFilter = (url.searchParams.get("voucherType") || "").trim().toUpperCase();
  const limit = Math.min(400, Math.max(20, Number(url.searchParams.get("limit") || "250") || 250));

  if (!UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const effEntityId = access.permissions.entityId || (UUID_RE.test(entityId) ? entityId : "");

  const conds = [eq(vouchers.tenant_id, tenantId), ne(vouchers.status, "CANCELLED")];
  if (effEntityId) conds.push(eq(vouchers.entity_id, effEntityId));
  if (voucherTypeFilter && voucherTypeFilter !== "ALL") conds.push(eq(vouchers.voucher_type, voucherTypeFilter));

  const rows = await db
    .select({
      id: vouchers.id,
      entity_id: vouchers.entity_id,
      voucher_number: vouchers.voucher_number,
      voucher_type: vouchers.voucher_type,
      party_name: vouchers.party_name,
      party_gstin: vouchers.party_gstin,
      supplier_invoice_no: vouchers.supplier_invoice_no,
      supplier_invoice_date: vouchers.supplier_invoice_date,
      bill_of_entry_no: vouchers.bill_of_entry_no,
      bill_of_entry_date: vouchers.bill_of_entry_date,
      port_code: vouchers.port_code,
      bill_of_lading_no: vouchers.bill_of_lading_no,
      posting_date: vouchers.posting_date,
      total_amount: vouchers.total_amount,
      is_import: vouchers.is_import,
      narration: vouchers.narration,
    })
    .from(vouchers)
    .where(and(...conds))
    .orderBy(desc(vouchers.posting_date), desc(vouchers.created_at))
    .limit(limit);

  const loaded = await loadModel(tenantId);
  const weights: DuplicateMlWeights = loaded.state?.weights ?? DEFAULT_DUPLICATE_ML_WEIGHTS;

  const suspectPairs: Array<{
    probability: number;
    riskBand: string;
    reasons: string[];
    features: ReturnType<typeof extractDuplicateFeatures>;
    voucherA: { id: string; voucherNumber: string; voucherType: string; postingDate: string; partyName: string; billNo: string; boeNo: string; totalAmount: number };
    voucherB: { id: string; voucherNumber: string; voucherType: string; postingDate: string; partyName: string; billNo: string; boeNo: string; totalAmount: number };
  }> = [];

  for (let i = 0; i < rows.length; i++) {
    const a = rows[i];
    for (let j = i + 1; j < rows.length; j++) {
      const b = rows[j];
      if (a.entity_id !== b.entity_id) continue;
      if (a.voucher_type !== b.voucher_type) continue;
      const features = extractDuplicateFeatures(
        {
          voucherType: a.voucher_type,
          partyName: a.party_name,
          partyGstin: a.party_gstin,
          supplierInvoiceNo: a.supplier_invoice_no,
          supplierInvoiceDate: a.supplier_invoice_date,
          billOfEntryNo: a.bill_of_entry_no,
          billOfEntryDate: a.bill_of_entry_date,
          billOfLadingNo: a.bill_of_lading_no,
          postingDate: a.posting_date,
          totalAmount: a.total_amount,
          narration: a.narration,
        },
        b
      );
      if (features.boeExact === 0 && features.refSim < 0.55 && features.amtProx < 0.65) continue;
      if (features.boeExact === 0 && features.refSim < 0.35 && features.dateProx < 0.6) continue;
      const prob = predictDuplicateProbability(features, weights);
      if (prob < 0.62) continue;
      const reasons: string[] = [];
      if (features.boeExact === 1) reasons.push("Exact BOE No. match");
      if (features.refSim >= 0.99) reasons.push("Bill/Inv# exact match");
      else if (features.refSim >= 0.72) reasons.push(`Similar Bill/Inv# (${Math.round(features.refSim * 100)}%)`);
      if (features.gstinExact === 1) reasons.push("Same GSTIN");
      if (features.partySim >= 0.78) reasons.push(`Party similarity ${Math.round(features.partySim * 100)}%`);
      if (features.amtProx >= 0.95) reasons.push("Amount ~exact match");
      if (features.dateProx >= 0.99) reasons.push("Same date");
      if (features.blOrNarrSim >= 0.99) reasons.push("Same BL/AWB No.");
      suspectPairs.push({
        probability: prob,
        riskBand: prob >= 0.9 ? "HIGH_RISK_DUPLICATE" : "LIKELY_DUPLICATE_REVIEW",
        reasons,
        features,
        voucherA: {
          id: a.id,
          voucherNumber: a.voucher_number,
          voucherType: a.voucher_type,
          postingDate: a.posting_date,
          partyName: a.party_name,
          billNo: a.supplier_invoice_no || "",
          boeNo: a.bill_of_entry_no || "",
          totalAmount: Number(a.total_amount || 0),
        },
        voucherB: {
          id: b.id,
          voucherNumber: b.voucher_number,
          voucherType: b.voucher_type,
          postingDate: b.posting_date,
          partyName: b.party_name,
          billNo: b.supplier_invoice_no || "",
          boeNo: b.bill_of_entry_no || "",
          totalAmount: Number(b.total_amount || 0),
        },
      });
    }
  }

  suspectPairs.sort((x, y) => y.probability - x.probability);

  return NextResponse.json({
    ok: true,
    scannedVouchers: rows.length,
    suspectCount: suspectPairs.length,
    highRiskCount: suspectPairs.filter((s) => s.riskBand === "HIGH_RISK_DUPLICATE").length,
    model: loaded.state ?? trainDuplicateEntryMlModel(loaded.labels, loaded.version, modelKeyForTenant(tenantId)),
    suspectPairs: suspectPairs.slice(0, 80),
  });
}

const scoreSchema = z.object({
  action: z.literal("score"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  voucherType: z.string().min(2).max(32),
  partyName: z.string().max(300).optional().default(""),
  partyGstin: z.string().max(20).optional().default(""),
  supplierInvoiceNo: z.string().max(80).optional().default(""),
  supplierInvoiceDate: z.string().max(20).optional().default(""),
  billOfEntryNo: z.string().max(80).optional().default(""),
  billOfEntryDate: z.string().max(20).optional().default(""),
  billOfLadingNo: z.string().max(80).optional().default(""),
  postingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  totalAmount: z.number().min(0).optional().default(0),
  narration: z.string().max(4000).optional().default(""),
  excludeVoucherId: z.string().uuid().optional(),
});

const feedbackSchema = z.object({
  action: z.literal("feedback"),
  tenantId: z.string().uuid(),
  isDuplicate: z.union([z.literal(0), z.literal(1)]),
  features: z.object({
    refSim: z.number().min(0).max(1),
    boeExact: z.number().min(0).max(1),
    gstinExact: z.number().min(0).max(1),
    partySim: z.number().min(0).max(1),
    amtProx: z.number().min(0).max(1),
    dateProx: z.number().min(0).max(1),
    blOrNarrSim: z.number().min(0).max(1),
  }),
});

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });

  if (body.action === "feedback") {
    const parsed = feedbackSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    const d = parsed.data;
    const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
    if (!access || !access.permissions.canPost) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const loaded = await loadModel(d.tenantId);
    const nextLabels: LabeledDuplicatePair[] = [
      { features: d.features, isDuplicate: d.isDuplicate, createdAt: new Date().toISOString() },
      ...loaded.labels,
    ].slice(0, 600);
    const nextState = trainDuplicateEntryMlModel(nextLabels, loaded.version, modelKeyForTenant(d.tenantId));
    const honestAcc = nextState.antiOverfit.bayesianSmoothedValAcc.toFixed(4);
    await upsertMlRegistryLocked({
      modelKey: modelKeyForTenant(d.tenantId),
      parametersJson: JSON.stringify({ state: nextState, labels: nextLabels }),
      accuracyScore: honestAcc,
      samplesTrained: nextLabels.length,
      tuningWindow: "L2_LOGISTIC_5FOLD_VALIDATED",
      maxVersion: 999,
    });
    return NextResponse.json({ ok: true, model: nextState, labelsStored: nextLabels.length });
  }

  const parsed = scoreSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const dtObj = new Date(`${d.postingDate}T00:00:00Z`);
  const fyYr = dtObj.getUTCMonth() >= 3 ? dtObj.getUTCFullYear() : dtObj.getUTCFullYear() - 1;
  const peers = await db
    .select({
      id: vouchers.id,
      voucher_number: vouchers.voucher_number,
      voucher_type: vouchers.voucher_type,
      party_name: vouchers.party_name,
      party_gstin: vouchers.party_gstin,
      supplier_invoice_no: vouchers.supplier_invoice_no,
      supplier_invoice_date: vouchers.supplier_invoice_date,
      bill_of_entry_no: vouchers.bill_of_entry_no,
      bill_of_entry_date: vouchers.bill_of_entry_date,
      port_code: vouchers.port_code,
      bill_of_lading_no: vouchers.bill_of_lading_no,
      posting_date: vouchers.posting_date,
      total_amount: vouchers.total_amount,
      is_import: vouchers.is_import,
      narration: vouchers.narration,
    })
    .from(vouchers)
    .where(
      and(
        eq(vouchers.tenant_id, d.tenantId),
        eq(vouchers.entity_id, d.entityId),
        ne(vouchers.status, "CANCELLED"),
        gte(vouchers.posting_date, `${fyYr}-04-01`),
        lte(vouchers.posting_date, `${fyYr + 1}-03-31`)
      )
    )
    .limit(2000);

  const loaded = await loadModel(d.tenantId);
  const hit = scoreCandidateAgainstPeers(
    {
      voucherType: d.voucherType,
      partyName: d.partyName,
      partyGstin: d.partyGstin,
      supplierInvoiceNo: d.supplierInvoiceNo,
      supplierInvoiceDate: d.supplierInvoiceDate,
      billOfEntryNo: d.billOfEntryNo,
      billOfEntryDate: d.billOfEntryDate,
      billOfLadingNo: d.billOfLadingNo,
      postingDate: d.postingDate,
      totalAmount: d.totalAmount,
      narration: d.narration,
      excludeVoucherId: d.excludeVoucherId,
    },
    peers,
    loaded.state?.weights ?? DEFAULT_DUPLICATE_ML_WEIGHTS
  );

  return NextResponse.json({
    ok: true,
    flagged: Boolean(hit),
    match: hit,
    modelSource: loaded.state?.source ?? "DEFAULT_STATUTORY_PRIOR",
  });
}
