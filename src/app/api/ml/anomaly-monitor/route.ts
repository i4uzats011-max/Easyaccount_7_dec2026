import { NextResponse, connection } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, entities, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { runDrCrBalanceMlCheck } from "@/lib/dr-cr-balance-ml";
import { extractPdfTextAndOcr } from "@/lib/pdf-ocr-extractor";
import {
  applyDualVerification,
  comparePdfAgainstEntry,
  extractFieldsFromPdfText,
  loadVoucherAnomalyQueue,
  runTenantAnomalyScan,
  saveVoucherAnomalyQueue,
} from "@/lib/pdf-entry-anomaly-ml";

/**
 * GET /api/ml/anomaly-monitor?tenantId=...&scope=audit|user&includeVerified=0|1
 * Serves BOTH:
 *   1) dr_cr_balance_ml — live entity/voucher/opening Dr=Cr equality check
 *   2) pdf_entry_anomaly_ml — PDF vs Entry field-by-field anomalies with DUAL sign-off (User + Auditor)
 */
export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const scope = (url.searchParams.get("scope") || "audit").toLowerCase();
  const includeVerified = url.searchParams.get("includeVerified") === "1";
  if (!tenantId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const [drCrReport, queue] = await Promise.all([
    runDrCrBalanceMlCheck(tenantId, false),
    loadVoucherAnomalyQueue(tenantId),
  ]);

  const userIdent = (user.email || user.id || "").toLowerCase();
  const userIdStr = (user.id || "").toLowerCase();

  const branchEntityId = access.permissions.entityId;
  const scopedRecords = branchEntityId
    ? queue.records.filter((r) => r.entityId === branchEntityId)
    : queue.records;

  let records = scopedRecords;
  if (scope === "user") {
    // Creator's entries (or all entries if creator field is blank/legacy import so user can still verify)
    const own = records.filter((r) => {
      const c = (r.entryCreatedBy || "").toLowerCase();
      return c === userIdent || c === userIdStr;
    });
    records = own.length > 0 ? own : records;
  }

  const activeRecords = includeVerified ? records : records.filter((r) => !r.fullyVerified);
  const pendingBoth = scopedRecords.filter((r) => !r.userVerifiedAt && !r.auditVerifiedAt).length;
  const awaitingAudit = scopedRecords.filter((r) => Boolean(r.userVerifiedAt) && !r.auditVerifiedAt).length;
  const awaitingUser = scopedRecords.filter((r) => !r.userVerifiedAt && Boolean(r.auditVerifiedAt)).length;
  const fullyVerified = scopedRecords.filter((r) => r.fullyVerified).length;

  return NextResponse.json({
    ok: true,
    drCrModel: drCrReport,
    pdfAnomalyModel: {
      modelKey: "pdf_entry_anomaly_ml",
      lastScanAt: queue.lastScanAt,
      counts: {
        totalActive: scopedRecords.filter((r) => !r.fullyVerified).length,
        pendingBoth,
        awaitingAudit,
        awaitingUser,
        fullyVerified,
      },
      records: activeRecords,
    },
  });
}

const jsonActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("run_full_scan"),
    tenantId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("verify_anomaly"),
    tenantId: z.string().uuid(),
    anomalyId: z.string().min(3).max(200),
    role: z.enum(["USER", "AUDIT"]),
    note: z.string().max(400).optional(),
  }),
]);

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const contentType = request.headers.get("content-type") || "";
  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData().catch(() => null);
    const tenantId = String(form?.get("tenantId") || "");
    const voucherId = String(form?.get("voucherId") || "");
    const file = form?.get("file");
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!tenantId || !uuidRe.test(tenantId) || !voucherId || !uuidRe.test(voucherId) || !(file instanceof File)) {
      return NextResponse.json({ error: "Valid tenantId UUID, voucherId UUID, and PDF/image file are required" }, { status: 400 });
    }
    if (!(file instanceof File) || file.size > 25 * 1024 * 1024) {
      return NextResponse.json({ error: "PDF/image file exceeds 25 MB limit." }, { status: 400 });
    }
    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (!access.permissions.canCreate && access.role !== "MASTER_ADMIN" && access.role !== "AUDITOR") {
      return NextResponse.json({ error: "Insufficient permissions to upload anomaly evidence." }, { status: 403 });
    }

    const [vch] = await db
      .select()
      .from(vouchers)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId)))
      .limit(1);
    if (!vch) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
    if (access.permissions.entityId && access.permissions.entityId !== vch.entity_id) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }
    const [ent] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.id, vch.entity_id), eq(entities.tenant_id, tenantId)))
      .limit(1);

    const bytes = Buffer.from(await file.arrayBuffer());
    const extracted = await extractPdfTextAndOcr(bytes, file.name).catch(() => ({ text: "", usedOcr: false }));
    const rawText = extracted.text || new TextDecoder("latin1").decode(bytes);
    const pdfFields = extractFieldsFromPdfText(rawText);
    const fieldDiffs = comparePdfAgainstEntry(pdfFields, {
      voucherNumber: vch.voucher_number,
      supplierInvoiceNo: vch.supplier_invoice_no || "",
      postingDate: vch.posting_date,
      partyGstin: vch.party_gstin || "",
      taxableAmount: Number(vch.taxable_amount || 0),
      gstAmount: Number(vch.gst_amount || 0),
      totalAmount: Number(vch.total_amount || 0),
    });

    const queue = await loadVoucherAnomalyQueue(tenantId);
    const anomalyId = `pdf:${voucherId}`;
    const hasCritical = fieldDiffs.some((d) => d.severity === "CRITICAL");
    const hasHigh = fieldDiffs.some((d) => d.severity === "HIGH");
    const now = new Date().toISOString();

    if (fieldDiffs.length > 0) {
      const rec = {
        id: anomalyId,
        tenantId,
        entityId: vch.entity_id,
        companyCode: ent?.company_code || "",
        voucherId: vch.id,
        voucherNumber: vch.voucher_number,
        voucherType: vch.voucher_type,
        postingDate: vch.posting_date,
        partyName: vch.party_name || "",
        entryTotalAmount: Number(vch.total_amount || 0),
        entryCreatedBy: vch.created_by || user.email || user.id,
        anomalySource: "PDF_VS_ENTRY" as const,
        fileName: file.name,
        anomalyScore: hasCritical ? 0.96 : hasHigh ? 0.82 : 0.62,
        severity: (hasCritical ? "CRITICAL" : hasHigh ? "HIGH" : "MEDIUM") as "CRITICAL" | "HIGH" | "MEDIUM",
        summary: `${fieldDiffs.length} mismatch(es) found between PDF "${file.name}" and Entry ${vch.voucher_number}.`,
        fieldDiffs,
        detectedAt: now,
        fullyVerified: false,
      };
      const others = queue.records.filter((r) => r.id !== anomalyId);
      await saveVoucherAnomalyQueue(tenantId, {
        ...queue,
        records: [rec, ...others],
        lastScanAt: now,
      });
    }

    return NextResponse.json({
      ok: true,
      matched: fieldDiffs.length === 0,
      extractedFields: pdfFields,
      fieldDiffs,
      usedOcr: extracted.usedOcr,
      anomalyId: fieldDiffs.length > 0 ? anomalyId : null,
      message:
        fieldDiffs.length === 0
          ? `PDF "${file.name}" matches Entry ${vch.voucher_number} — Zero anomalies ✓`
          : `Found ${fieldDiffs.length} mismatch(es) between PDF & Entry — pushed to User & Audit Anomaly Queues.`,
    });
  }

  const body = await request.json().catch(() => null);
  const parsed = jsonActionSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  if (d.action === "run_full_scan") {
    if (!access.permissions.canCreate && access.role !== "MASTER_ADMIN" && access.role !== "AUDITOR") {
      return NextResponse.json({ error: "Write or Auditor permission required to run full anomaly scan." }, { status: 403 });
    }
    if (access.permissions.entityId) {
      return NextResponse.json({ error: "Workspace-wide access required to run tenant-wide anomaly scan." }, { status: 403 });
    }
    const [drCrModel, queue] = await Promise.all([
      runDrCrBalanceMlCheck(d.tenantId, true),
      runTenantAnomalyScan(d.tenantId),
    ]);
    return NextResponse.json({
      ok: true,
      drCrModel,
      totalActive: queue.records.filter((r) => !r.fullyVerified).length,
      lastScanAt: queue.lastScanAt,
    });
  }

  if (access.permissions.entityId) {
    const queue = await loadVoucherAnomalyQueue(d.tenantId);
    const targetRec = queue.records.find((r) => r.id === d.anomalyId);
    if (!targetRec) return NextResponse.json({ error: "Anomaly record not found" }, { status: 404 });
    if (targetRec.entityId !== access.permissions.entityId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }
  }

  if (d.role === "AUDIT" && access.role !== "MASTER_ADMIN" && access.role !== "AUDITOR") {
    return NextResponse.json(
      { error: "Only Master Admin or Auditor role can record an Auditor anomaly sign-off." },
      { status: 403 }
    );
  }
  if (d.role === "USER" && !access.permissions.canCreate && access.role !== "MASTER_ADMIN" && access.role !== "AUDITOR") {
    return NextResponse.json({ error: "Insufficient permissions to sign off anomaly." }, { status: 403 });
  }

  const updated = await applyDualVerification({
    tenantId: d.tenantId,
    anomalyId: d.anomalyId,
    role: d.role,
    verifierIdentity: user.email || user.id,
    note: d.note,
  });
  if (!updated) return NextResponse.json({ error: "Anomaly record not found" }, { status: 404 });

  return NextResponse.json({
    ok: true,
    record: updated,
    message: updated.fullyVerified
      ? "Both User & Auditor verified — Anomaly cleared from active queue ✓"
      : `${d.role === "USER" ? "User" : "Auditor"} verification saved. Waiting for ${d.role === "USER" ? "Auditor" : "User"} sign-off to clear.`,
  });
}
