import { NextResponse } from "next/server";
import {
  evaluateTdsWorkingWorkspace,
  parseCsiFileText,
  parseTdsWorkingFileBuffer,
  TDS_ACT_KNOWLEDGE_META,
  TDS_SECTION_RULES,
  type ParsedCsiSummary,
  type TdsFormType,
  type TdsQuarter,
  type TdsWorkingInputRow,
} from "@/lib/tds-working-engine";

/**
 * Stateless Public + ERP TDS Working Utility API:
 * Processes uploaded Excel/CSV TDS sheets and OLTAS .csi files under updated
 * Income-tax Act, 2025 (effective 01-Apr-2026) & Income-tax Act, 1961 rules.
 * Stores ZERO user rows, PANs, TANs, or CSI files on server disk or database.
 */
export async function POST(request: Request) {
  const ct = request.headers.get("content-type") || "";

  if (ct.includes("application/json")) {
    const body = (await request.json().catch(() => null)) as {
      deductor?: Record<string, unknown>;
      rows?: TdsWorkingInputRow[];
      csiSummary?: ParsedCsiSummary | null;
      asOfDate?: string;
    } | null;

    if (!body || !Array.isArray(body.rows)) {
      return NextResponse.json({ error: "rows array required" }, { status: 400 });
    }

    const ist = new Date(Date.now() + 330 * 60_000);
    const curStartYear = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
    const defaultFy = `${curStartYear}-${String(curStartYear + 1).slice(-2)}`;
    const m = ist.getUTCMonth();
    const defaultQuarter: TdsQuarter = m >= 3 && m <= 5 ? "Q1" : m >= 6 && m <= 8 ? "Q2" : m >= 9 && m <= 11 ? "Q3" : "Q4";

    const result = evaluateTdsWorkingWorkspace({
      deductor: {
        tan: typeof body.deductor?.tan === "string" ? body.deductor.tan : undefined,
        pan: typeof body.deductor?.pan === "string" ? body.deductor.pan : undefined,
        name: typeof body.deductor?.name === "string" ? body.deductor.name : undefined,
        category: body.deductor?.category === "NON_COMPANY" ? "NON_COMPANY" : "COMPANY",
        financialYear: typeof body.deductor?.financialYear === "string" ? body.deductor.financialYear : defaultFy,
        quarter: (["Q1", "Q2", "Q3", "Q4"].includes(String(body.deductor?.quarter))
          ? String(body.deductor?.quarter)
          : defaultQuarter) as TdsQuarter,
        formType: (["26Q", "24Q", "27Q", "27EQ"].includes(String(body.deductor?.formType))
          ? String(body.deductor?.formType)
          : "26Q") as TdsFormType,
        address: typeof body.deductor?.address === "string" ? body.deductor.address : undefined,
        stateName: typeof body.deductor?.stateName === "string" ? body.deductor.stateName : undefined,
        pincode: typeof body.deductor?.pincode === "string" ? body.deductor.pincode : undefined,
        responsibleName: typeof body.deductor?.responsibleName === "string" ? body.deductor.responsibleName : undefined,
        responsibleDesignation:
          typeof body.deductor?.responsibleDesignation === "string"
            ? body.deductor.responsibleDesignation
            : undefined,
        email: typeof body.deductor?.email === "string" ? body.deductor.email : undefined,
      },
      rows: body.rows.slice(0, 2000),
      csiSummary: body.csiSummary ?? null,
      asOfDate: body.asOfDate,
    });

    return NextResponse.json({
      ok: true,
      stateless: true,
      knowledgeMeta: TDS_ACT_KNOWLEDGE_META,
      sectionRules: TDS_SECTION_RULES,
      ...result,
    });
  }

  const form = await request.formData().catch(() => null);
  if (!form) {
    return NextResponse.json({ error: "Upload Excel (.xlsx/.csv) or .csi file" }, { status: 400 });
  }

  const uploaded = form.getAll("files").filter((f): f is File => f instanceof File);
  if (uploaded.length === 0) {
    return NextResponse.json({ error: "At least one .xlsx/.csv or .csi file required" }, { status: 400 });
  }
  if (uploaded.length > 5 || uploaded.reduce((s, f) => s + f.size, 0) > 15 * 1024 * 1024) {
    return NextResponse.json({ error: "Maximum 5 files / 15 MB per stateless TDS request" }, { status: 400 });
  }

  let parsedRows: TdsWorkingInputRow[] = [];
  let csiSummary: ParsedCsiSummary | null = null;
  const filesSummary: Array<{ fileName: string; role: string; info: string }> = [];

  for (const f of uploaded) {
    const buf = Buffer.from(await f.arrayBuffer());
    const lower = f.name.toLowerCase();
    if (lower.endsWith(".csi")) {
      csiSummary = parseCsiFileText(buf.toString("utf8"), f.name);
      filesSummary.push({
        fileName: f.name,
        role: "CSI_CHALLAN_FILE",
        info:
          csiSummary.challans.length > 0
            ? `${csiSummary.challans.length} challan(s) • ₹${csiSummary.totalDeposited.toLocaleString("en-IN")}`
            : `Signed CSI uploaded (${buf.byteLength} bytes)`,
      });
    } else if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm") || lower.endsWith(".csv") || lower.endsWith(".txt")) {
      let sheetRows: TdsWorkingInputRow[];
      try {
        sheetRows = await parseTdsWorkingFileBuffer(buf, f.name);
      } catch {
        return NextResponse.json(
          { error: `"${f.name}" could not be parsed as a valid TDS Excel/CSV sheet.` },
          { status: 422 }
        );
      }
      parsedRows = parsedRows.concat(sheetRows);
      filesSummary.push({
        fileName: f.name,
        role: "TDS_WORKING_SHEET",
        info: `${sheetRows.length} deductee row(s) extracted`,
      });
    }
  }

  const deductorRaw = String(form.get("deductorJson") || "{}");
  let deductorParsed: Record<string, unknown> = {};
  try {
    deductorParsed = JSON.parse(deductorRaw) as Record<string, unknown>;
  } catch {
    deductorParsed = {};
  }

  const existingRowsRaw = String(form.get("existingRowsJson") || "[]");
  if (parsedRows.length === 0) {
    try {
      const prev = JSON.parse(existingRowsRaw) as TdsWorkingInputRow[];
      if (Array.isArray(prev)) parsedRows = prev;
    } catch {
      parsedRows = [];
    }
  }

  const result = evaluateTdsWorkingWorkspace({
    deductor: deductorParsed as Parameters<typeof evaluateTdsWorkingWorkspace>[0]["deductor"],
    rows: parsedRows.slice(0, 2000),
    csiSummary,
  });

  return NextResponse.json({
    ok: true,
    stateless: true,
    filesSummary,
    knowledgeMeta: TDS_ACT_KNOWLEDGE_META,
    sectionRules: TDS_SECTION_RULES,
    ...result,
  });
}
