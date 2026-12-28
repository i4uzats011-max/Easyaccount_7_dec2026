import { NextResponse } from "next/server";
import { parseContainerFilesToBundle } from "@/lib/pdf-ocr-extractor";
import { buildNicBoeEwayBillJson, validateNicBoeEwayJson } from "@/lib/eway-boe-json";

/**
 * Stateless Public Utility Endpoint:
 * Converts uploaded Bill of Entry (BOE) PDF + Commercial Invoice PDF + Packing List PDF
 * directly into official NIC E-Way Bill JSON (`version: "1.0.0621"`) without login.
 * Reads zero tenant/database data and enforces strict file count & byte limits.
 */
export async function POST(request: Request) {
  const form = await request.formData().catch(() => null);
  const uploaded = form ? form.getAll("files").filter((f): f is File => f instanceof File) : [];
  if (uploaded.length === 0) {
    return NextResponse.json(
      { error: "Upload Bill of Entry (BOE PDF), Commercial Invoice PDF, or Packing List PDF." },
      { status: 400 }
    );
  }
  if (uploaded.length > 10) {
    return NextResponse.json({ error: "Maximum 10 files allowed per public JSON conversion." }, { status: 400 });
  }
  const totalBytes = uploaded.reduce((s, f) => s + f.size, 0);
  if (totalBytes > 30 * 1024 * 1024) {
    return NextResponse.json({ error: "Total upload size exceeds 30 MB limit." }, { status: 400 });
  }

  let parsed: Awaited<ReturnType<typeof parseContainerFilesToBundle>>;
  try {
    parsed = await parseContainerFilesToBundle(uploaded);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? `Could not parse uploaded file(s): ${err.message}` : "Malformed PDF/Excel upload." },
      { status: 422 }
    );
  }
  const { draft, invoice, boe, filesSummary, missingSignals } = parsed;
  const ewayJsonPayload = buildNicBoeEwayBillJson({
    draft,
    itemNamesAndDescs: draft.lines.map((l, idx) => ({
      productName: l.itemName,
      productDesc: draft.rawBoeDescriptions?.[idx] || l.itemName,
    })),
    preserveBoeIgstTotal: true,
  });
  const ewayValidation = validateNicBoeEwayJson(ewayJsonPayload, {
    totalAssessableInr: boe?.totalAssessableValueInr || draft.totalAssessableInr,
    bcdInr: boe?.bcdInr ?? draft.bcdInr,
    swsInr: boe?.swsInr ?? draft.swsInr,
    caidcOrOtherDutyInr: boe?.caidcOrOtherDutyInr ?? draft.caidcOrOtherDutyInr,
    totalIgstInr: boe?.igstInr || draft.totalIgstInr,
  });

  return NextResponse.json({
    ok: true,
    draft,
    ewayJsonPayload,
    ewayValidation,
    invoiceMeta: invoice
      ? {
          exporterName: invoice.exporterName,
          exporterAddress: invoice.exporterAddress,
          consigneeName: invoice.consigneeName,
          consigneeGstin: invoice.consigneeGstin,
          consigneeAddress: invoice.consigneeAddress,
          containerNo: invoice.containerNo,
          blNo: invoice.blNo,
        }
      : null,
    boeMeta: boe
      ? {
          portCode: boe.portCode,
          boeNo: boe.boeNo,
          boeDate: boe.boeDate,
          supplierName: boe.supplierName,
          challanNo: boe.challanNo,
          bcdInr: boe.bcdInr,
          swsInr: boe.swsInr,
          igstInr: boe.igstInr,
          fineInr: boe.fineInr,
          totalAssessableValueInr: boe.totalAssessableValueInr,
        }
      : null,
    filesSummary,
    missingSignals,
  });
}
