import { NextResponse } from "next/server";
import { readXlsxWorkbookFromBuffer } from "@/lib/xlsx-reader";
import {
  decodeUploadedTextBytes,
  mergeTallyMasterCatalogs,
  parseTallyMasterSheetRows,
  parseTallyMasterUploadText,
  parseTallySampleVoucherXml,
  type TallyMasterParseReport,
  type TallyMasterStockCandidate,
  type TallySampleVoucherTemplate,
} from "@/lib/tally-stock-matcher";

/**
 * Stateless Tally Stock Master Parser (.xlsx, .xlsm, .csv, .tsv, .txt, .xml).
 * Accepts 1 or more Excel/CSV/XML master exports (e.g. Master.xlsx + Tally.xlsx),
 * merges Stock Groups, Units, Alternate Units, HSN & GST% in memory with ZERO server storage,
 * and returns a unified catalog for persistent client-side matching.
 */
export async function POST(request: Request) {
  const form = await request.formData().catch(() => null);
  const uploaded = form ? form.getAll("files").filter((f): f is File => f instanceof File) : [];
  if (uploaded.length === 0) {
    return NextResponse.json(
      { error: "Upload one or more Excel (.xlsx/.xlsm), CSV, TXT, or Tally XML Stock Master files." },
      { status: 400 }
    );
  }
  if (uploaded.length > 10) {
    return NextResponse.json({ error: "Maximum 10 Stock Master files allowed per upload." }, { status: 400 });
  }
  const totalBytes = uploaded.reduce((s, f) => s + f.size, 0);
  if (totalBytes > 50 * 1024 * 1024) {
    return NextResponse.json({ error: "Total upload size exceeds 50 MB limit." }, { status: 400 });
  }

  const catalogs: TallyMasterStockCandidate[][] = [];
  const collectedLedgers = new Set<string>();
  const collectedGodowns = new Set<string>();
  const collectedVoucherTypes = new Set<string>();
  let detectedSampleTemplate: TallySampleVoucherTemplate | null = null;
  const fileReports: Array<{
    fileName: string;
    format: TallyMasterParseReport["format"];
    validNamedItems: number;
    withHsnCount: number;
    stockGroupsCount: number;
    note: string;
  }> = [];

  for (const file of uploaded) {
    const lower = file.name.toLowerCase();
    const buf = Buffer.from(await file.arrayBuffer());

    if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm")) {
      let sheets: ReturnType<typeof readXlsxWorkbookFromBuffer>;
      try {
        sheets = readXlsxWorkbookFromBuffer(buf, 100000);
      } catch {
        return NextResponse.json(
          { error: `"${file.name}" could not be read as a valid Excel (.xlsx/.xlsm) workbook.` },
          { status: 422 }
        );
      }
      if (sheets.length === 0) {
        fileReports.push({
          fileName: file.name,
          format: "EXCEL_LIST_OF_ITEMS",
          validNamedItems: 0,
          withHsnCount: 0,
          stockGroupsCount: 0,
          note: "No worksheets detected in Excel workbook.",
        });
        continue;
      }
      // Parse every non-empty sheet in the workbook and merge
      const sheetCatalogs: TallyMasterStockCandidate[][] = [];
      let bestReport: TallyMasterParseReport | null = null;
      for (const sh of sheets) {
        const rep = parseTallyMasterSheetRows(sh.rows);
        if (rep.items.length > 0) {
          sheetCatalogs.push(rep.items);
          if (!bestReport || rep.items.length > bestReport.items.length) {
            bestReport = rep;
          }
        }
      }
      const mergedSheetItems =
        sheetCatalogs.length > 1 ? mergeTallyMasterCatalogs(sheetCatalogs) : sheetCatalogs[0] || [];
      if (mergedSheetItems.length > 0) catalogs.push(mergedSheetItems);
      fileReports.push({
        fileName: file.name,
        format: bestReport?.format || "EXCEL_LIST_OF_ITEMS",
        validNamedItems: mergedSheetItems.length,
        withHsnCount: mergedSheetItems.filter((i) => Boolean(i.hsnCode)).length,
        stockGroupsCount: bestReport?.stockGroups?.length || 0,
        note: bestReport?.recommendationNote || `Parsed ${mergedSheetItems.length} items from Excel.`,
      });
    } else if (lower.endsWith(".xls")) {
      // Legacy BIFF .xls or HTML-saved .xls fallback as text if XML/TSV, else instruct .xlsx/.csv
      const decoded = decodeUploadedTextBytes(new Uint8Array(buf));
      const rep = parseTallyMasterUploadText(decoded);
      if (rep.items.length === 0) {
        return NextResponse.json(
          {
            error: `"${file.name}" is legacy binary .xls format. Please save/export as .xlsx or .csv in Excel/Tally and upload.`,
          },
          { status: 400 }
        );
      }
      catalogs.push(rep.items);
      fileReports.push({
        fileName: file.name,
        format: rep.format,
        validNamedItems: rep.validNamedItems,
        withHsnCount: rep.withHsnCount,
        stockGroupsCount: rep.stockGroups?.length || 0,
        note: rep.recommendationNote,
      });
    } else {
      const decoded = decodeUploadedTextBytes(new Uint8Array(buf));
      const rep = parseTallyMasterUploadText(decoded);
      if (rep.items.length > 0) catalogs.push(rep.items);
      (rep.ledgers || []).forEach((l) => collectedLedgers.add(l));
      (rep.godowns || []).forEach((g) => collectedGodowns.add(g));
      (rep.voucherTypes || []).forEach((v) => collectedVoucherTypes.add(v));

      let extraNote = rep.recommendationNote;
      if (lower.endsWith(".xml") || /<VOUCHER\b/i.test(decoded)) {
        const sampleTpl = parseTallySampleVoucherXml(decoded, file.name);
        if (sampleTpl) {
          (sampleTpl.allLedgerNames || []).forEach((l) => collectedLedgers.add(l));
          (sampleTpl.voucherTypes || []).forEach((v) => collectedVoucherTypes.add(v));
          if (sampleTpl.godownName) collectedGodowns.add(sampleTpl.godownName);
          const currentScore =
            (detectedSampleTemplate?.usesForexAmounts ? 10 : 0) +
            Object.keys(detectedSampleTemplate?.igstLedgersByRate || {}).length +
            (detectedSampleTemplate?.partyLedgerNames?.length || 0);
          const candidateScore =
            (sampleTpl.usesForexAmounts ? 10 : 0) +
            Object.keys(sampleTpl.igstLedgersByRate || {}).length +
            (sampleTpl.partyLedgerNames?.length || 0);
          if (!detectedSampleTemplate || candidateScore >= currentScore) {
            detectedSampleTemplate = sampleTpl;
          }
          extraNote = `Learned Tally Format (${sampleTpl.companyName || "Open Company"}): ${sampleTpl.detectedLedgersSummary.join(", ")}${sampleTpl.partyLedgerNames?.length ? ` • ${sampleTpl.partyLedgerNames.length} supplier ledger(s)` : ""}`;
        }
      }

      fileReports.push({
        fileName: file.name,
        format: rep.format,
        validNamedItems: rep.validNamedItems,
        withHsnCount: rep.withHsnCount,
        stockGroupsCount: rep.stockGroups?.length || 0,
        note: extraNote,
      });
    }
  }

  const mergedItems = catalogs.length > 1 ? mergeTallyMasterCatalogs(catalogs) : catalogs[0] || [];
  if (mergedItems.length === 0 && collectedLedgers.size === 0 && !detectedSampleTemplate) {
    return NextResponse.json(
      {
        error:
          "No Tally Stock Items, Ledgers, or Sample Vouchers found. Upload Tally's Excel export (.xlsx) and/or DayBook/Master XML (.xml).",
        fileReports,
      },
      { status: 400 }
    );
  }

  const stockGroups = Array.from(
    new Set(mergedItems.map((i) => i.parentGroup).filter((g) => Boolean(g)))
  ).sort();

  return NextResponse.json({
    ok: true,
    stateless: true,
    totalItems: mergedItems.length,
    withHsnCount: mergedItems.filter((i) => Boolean(i.hsnCode)).length,
    withAltUnitCount: mergedItems.filter((i) => Boolean(i.additionalUnit)).length,
    stockGroups,
    ledgers: Array.from(collectedLedgers).sort(),
    godowns: Array.from(collectedGodowns).sort(),
    voucherTypes: Array.from(collectedVoucherTypes).sort(),
    sampleTemplate: detectedSampleTemplate,
    fileReports,
    items: mergedItems,
  });
}
