import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/auth/server";
import { readXlsxWorkbookFromBuffer } from "@/lib/xlsx-reader";
import {
  type NormalizedVoucherDraft,
  parseDelimitedRows,
  parseEwayBillJsonText,
  parseTabularSheetRows,
} from "@/lib/boe-sheet-importer";

/**
 * Multi-format spreadsheet & E-Way JSON parser for Import Purchases (BOE) and Export Sales.
 * Accepts `.xlsx`, `.xlsm`, `.csv`, `.tsv`, `.json` (EWAY_BILL.json) OR pasted tabular text.
 * Returns normalized drafts with INR conversions, Dual UOMs, Assessable Value, Customs BCD+SWS, and IGST.
 */
export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const contentType = request.headers.get("content-type") || "";
  let drafts: NormalizedVoucherDraft[] = [];
  let fileName = "pasted-sheet.csv";
  let detectedSheetNames: string[] = [];

  if (contentType.includes("application/json")) {
    const body = (await request.json().catch(() => null)) as { text?: string; fileName?: string } | null;
    const raw = (body?.text || "").trim();
    fileName = body?.fileName || fileName;
    if (!raw) {
      return NextResponse.json({ error: "Provide spreadsheet/CSV/JSON content to parse." }, { status: 400 });
    }
    if (raw.length > 10 * 1024 * 1024) {
      return NextResponse.json({ error: "Pasted content too large (max 10 MB)." }, { status: 413 });
    }
    if (raw.startsWith("{") || raw.startsWith("[")) {
      try {
        drafts = parseEwayBillJsonText(raw);
      } catch {
        drafts = [];
      }
    }
    if (drafts.length === 0) {
      drafts = parseTabularSheetRows(parseDelimitedRows(raw));
    }
  } else {
    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Upload a .xlsx, .xlsm, .csv, .tsv, or EWAY_BILL .json file." }, { status: 400 });
    }
    fileName = file.name;
    if (file.size > 25 * 1024 * 1024) {
      return NextResponse.json({ error: "Spreadsheet file too large (max 25 MB)." }, { status: 413 });
    }
    const lower = file.name.toLowerCase();
    const buf = Buffer.from(await file.arrayBuffer());

    try {
      if (lower.endsWith(".json")) {
        drafts = parseEwayBillJsonText(buf.toString("utf8"));
      } else if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm")) {
        const sheets = readXlsxWorkbookFromBuffer(buf, 500);
        detectedSheetNames = sheets.map((s) => `${s.name} (${s.rows.length} rows)`);
        // Prefer processed Book1 / Sheet2 format first, then fallback across any matching sheet
        const ordered = [...sheets].sort((a, b) => {
          const score = (s: typeof a) => {
            const top = (s.rows[0] ?? []).join(" ").toLowerCase();
            if (top.includes("assable vlue") || top.includes("unit price usd")) return 3;
            if (top.includes("clerence rate") || top.includes("clearance rate")) return 2;
            if (top.includes("item name") || top.includes("product name")) return 1;
            return 0;
          };
          return score(b) - score(a);
        });
        for (const sh of ordered) {
          const parsed = parseTabularSheetRows(sh.rows);
          if (parsed.length > 0 && parsed.some((d) => d.lines.length > 0)) {
            drafts = parsed;
            break;
          }
        }
      } else {
        const txt = buf.toString("utf8");
        const trimmed = txt.trim();
        if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
          drafts = parseEwayBillJsonText(trimmed);
        } else {
          drafts = parseTabularSheetRows(parseDelimitedRows(trimmed));
        }
      }
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Could not parse uploaded spreadsheet/JSON file." },
        { status: 400 }
      );
    }
  }

  return NextResponse.json({
    ok: true,
    fileName,
    detectedSheetNames,
    draftsCount: drafts.length,
    totalLineItems: drafts.reduce((s, d) => s + d.lines.length, 0),
    drafts,
  });
}
