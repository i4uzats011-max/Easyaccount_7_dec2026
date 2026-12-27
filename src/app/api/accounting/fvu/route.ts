import { NextResponse, connection } from "next/server";
import { eq } from "drizzle-orm";
import { db, entities, tdsChallans, tenants } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { extractPanFromGstin } from "@/lib/gstin-utils";
import { uploadSystemAsset } from "@/lib/storage";

/**
 * Protean / TIN-NSDL FVU Input Return Generator (.txt / .fvu-ready)
 * Generates Form 26Q (Domestic TDS), 27Q (NRI TDS), or 27EQ (TCS)
 * from Lakebase Postgres tds_challans for direct TIN-NSDL validation & upload.
 */
export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const entityIdParam = (url.searchParams.get("entityId") || "").trim();
  const validEntityId =
    entityIdParam && entityIdParam !== "ALL" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entityIdParam)
      ? entityIdParam
      : null;
  const rawForm = (url.searchParams.get("form") ?? "26Q").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const formType = ["24Q", "26Q", "27Q", "27EQ", "138", "140", "144"].includes(rawForm) ? rawForm : "26Q";
  const now = new Date(Date.now() + 330 * 60_000);
  const fyStartYr = now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  const defaultTaxYear = `${fyStartYr}-${String((fyStartYr + 1) % 100).padStart(2, "0")}`;
  const defaultQuarter =
    now.getUTCMonth() >= 3 && now.getUTCMonth() <= 5
      ? "Q1"
      : now.getUTCMonth() >= 6 && now.getUTCMonth() <= 8
        ? "Q2"
        : now.getUTCMonth() >= 9 && now.getUTCMonth() <= 11
          ? "Q3"
          : "Q4";
  const rawQuarter = (url.searchParams.get("quarter") ?? defaultQuarter).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const quarter = ["Q1", "Q2", "Q3", "Q4"].includes(rawQuarter) ? rawQuarter : defaultQuarter;
  const rawTaxYear = (url.searchParams.get("taxYear") ?? defaultTaxYear).trim();
  const taxYear = /^\d{4}-\d{2}$/.test(rawTaxYear) ? rawTaxYear : defaultTaxYear;
  const isNewItAct2025 = taxYear >= "2026-27";
  const fvuTrack = isNewItAct2025
    ? { version: "FVU v1.1 (Tax Year 2026-27+ / Income-tax Act, 2025)", mappedForm: formType === "24Q" ? "Form 138" : formType === "26Q" ? "Form 140" : formType === "27Q" ? "Form 144" : formType }
    : { version: "FVU v9.5 (Up to FY 2025-26 / Income-tax Act, 1961)", mappedForm: formType };
  const download = url.searchParams.get("download") === "true";
  const archive = url.searchParams.get("archive") === "true";

  if (!tenantId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) {
    return NextResponse.json({ error: "Valid UUID tenantId required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && validEntityId && access.permissions.entityId !== validEntityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }
  const scopedEntityId = access.permissions.entityId || validEntityId;

  const [[tenant], entityRows, challanRows] = await Promise.all([
    db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1),
    db.select().from(entities).where(eq(entities.tenant_id, tenantId)),
    db.select().from(tdsChallans).where(eq(tdsChallans.tenant_id, tenantId)),
  ]);

  const scopedEntities = scopedEntityId ? entityRows.filter((e) => e.id === scopedEntityId) : entityRows;
  const scopedChallans = scopedEntityId ? challanRows.filter((r) => r.entity_id === scopedEntityId) : challanRows;
  const detectedTan = (scopedEntities.find((e) => e.tan_number)?.tan_number || "").trim().toUpperCase();
  const primaryTan = detectedTan;
  const detectedPan = (
    scopedEntities.find((e) => e.pan_number)?.pan_number ||
    tenant?.pan ||
    extractPanFromGstin(scopedEntities.find((e) => e.gstin)?.gstin || "") ||
    ""
  ).trim().toUpperCase();
  const primaryPan = detectedPan;
  const relevantRows =
    formType === "27EQ"
      ? scopedChallans.filter((r) => r.section_code.toUpperCase().startsWith("206C"))
      : formType === "24Q" || formType === "138"
        ? scopedChallans.filter((r) => r.section_code.toUpperCase().startsWith("192"))
        : formType === "27Q" || formType === "144"
          ? scopedChallans.filter((r) => r.section_code.toUpperCase().startsWith("195"))
          : scopedChallans.filter((r) => {
              const sc = r.section_code.toUpperCase();
              return !sc.startsWith("206C") && !sc.startsWith("192") && !sc.startsWith("195");
            });

  const warnings: string[] = [];
  if (!detectedTan) {
    warnings.push("TAN missing on active entities — field left blank until updated in OB52.");
  }
  if (!detectedPan) {
    warnings.push("PAN missing on tenant/entities — field left blank until updated in company master.");
  }
  const fvuFormCode = isNewItAct2025 ? fvuTrack.mappedForm.replace(/^Form\s+/i, "") : formType;
  if (isNewItAct2025 && fvuFormCode !== formType) {
    warnings.push(`Tax Year ${taxYear} maps legacy Form ${formType} -> ${fvuTrack.mappedForm} under ${fvuTrack.version}.`);
  }
  const panRx = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
  const missingPanCount = relevantRows.filter((r) => !panRx.test(String(r.pan || "").trim().toUpperCase())).length;
  if (missingPanCount > 0) {
    warnings.push(`${missingPanCount} deductee row(s) missing valid PAN (Sec 206AA 20% / 194Q 5% no-PAN cap check recommended).`);
  }

  const totalTds = relevantRows.reduce((s, r) => s + Number(r.tds_amount), 0);
  const totalBase = relevantRows.reduce((s, r) => s + Number(r.gross_amount), 0);
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10).replace(/-/g, "");

  // NSDL/Protean FVU Pipe/Caret delimited regular statement layout (sanitize ^ and newlines to prevent record injection)
  const fvuSafe = (v: unknown) => String(v ?? "").replace(/[\^\r\n]+/g, " ").trim();
  const lines: string[] = [];
  lines.push(`1^FH^NS1^R^${today}^1^D^${fvuSafe(primaryTan)}^EASYACCOUNT-ERP^`);
  const fyCode = taxYear.replace(/[^0-9]/g, "").slice(0, 6) || defaultTaxYear.replace(/[^0-9]/g, "");
  lines.push(
    `2^BH^1^1^${fvuSafe(fvuFormCode)}^${quarter}^${fyCode}^${fvuSafe(primaryTan)}^${fvuSafe(primaryPan)}^${fvuSafe(tenant?.name ?? "ENTERPRISE")}^${relevantRows.length}^${totalBase.toFixed(2)}^${totalTds.toFixed(2)}^`
  );
  if (!relevantRows[0]?.bsr_code || !relevantRows[0]?.challan_no) {
    warnings.push("Challan BSR/Serial missing on latest row — fields left blank until confirmed in Challan 281.");
  }
  const hasChallan = Boolean(relevantRows[0]?.challan_no);
  lines.push(
    `3^CD^1^1^1^${totalTds.toFixed(2)}^0.00^0.00^${totalTds.toFixed(2)}^281^${fvuSafe(relevantRows[0]?.bsr_code || "")}^${hasChallan ? today : ""}^${fvuSafe(relevantRows[0]?.challan_no || "")}^`
  );

  relevantRows.forEach((row, idx) => {
    const dedDate =
      row.created_at instanceof Date
        ? new Date(row.created_at.getTime() + 330 * 60_000).toISOString().slice(0, 10)
        : String(row.created_at).slice(0, 10);
    lines.push(
      `${idx + 4}^DD^1^1^${idx + 1}^${fvuSafe(row.pan || "PANNOTAVBL")}^${fvuSafe(row.deductee_name)}^${fvuSafe(row.section_code)}^${dedDate}^${Number(row.gross_amount).toFixed(2)}^${Number(row.tds_amount).toFixed(2)}^${fvuSafe(row.status)}^`
    );
  });

  const fvuContent = lines.join("\n") + "\n";
  const safeTanFile = String(primaryTan).replace(/[^A-Za-z0-9]/g, "").slice(0, 16) || "TANMISSING";
  const fileName = `FVU_${formType}_${quarter}_${safeTanFile}.txt`;

  let archivedS3Key: string | null = null;
  if (archive) {
    if (!access.permissions.canCreate && access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "Write permission required to archive FVU statement." }, { status: 403 });
    }
    const key = `fvu/${tenantId}/${fileName}`;
    await uploadSystemAsset(key, fvuContent, "text/plain");
    archivedS3Key = key;
  }

  if (download) {
    return new NextResponse(fvuContent, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fileName}"`,
      },
    });
  }

  return NextResponse.json({
    ok: true,
    formType,
    taxYear,
    fvuTrack,
    quarter,
    tan: primaryTan,
    pan: primaryPan,
    recordCount: relevantRows.length,
    totalBase,
    totalTax: totalTds,
    fileName,
    archivedS3Key,
    warnings,
    fvuPreview: fvuContent,
    note: "Input .txt generated in caret-delimited FH/BH/CD/DD layout. Run through Protean official FVU utility matching fvuTrack.version to produce final signed .fvu file.",
  });
}
