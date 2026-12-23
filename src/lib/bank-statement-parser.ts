import { inflateRawSync, inflateSync } from "node:zlib";

export interface ParsedBankTxn {
  txnDate: string;
  valueDate?: string;
  refNo: string;
  description: string;
  suggestedParty: string;
  debit: number;
  credit: number;
  detectedBank: string;
}

const MONTH_MAP: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  sept: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

export function normalizeIndianBankDate(raw: string | number): string {
  if (typeof raw === "number" && raw > 30000 && raw < 80000) {
    // Excel serial date epoch (1899-12-30)
    const ms = Date.UTC(1899, 11, 30) + Math.round(raw) * 86400 * 1000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  const s = String(raw || "").trim();
  if (/^\d+$/.test(s) && Number(s) > 35000 && Number(s) < 70000) {
    const ms = Date.UTC(1899, 11, 30) + Number(s) * 86400 * 1000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  }
  const dmyNum = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})/);
  if (dmyNum) {
    const yr = dmyNum[3].length === 2 ? `20${dmyNum[3]}` : dmyNum[3];
    return `${yr}-${dmyNum[2].padStart(2, "0")}-${dmyNum[1].padStart(2, "0")}`;
  }
  const dmyText = s.match(/^(\d{1,2})[-/\s]([A-Za-z]{3,4})[-/\s,]?(\d{2,4})/);
  if (dmyText) {
    const m = MONTH_MAP[dmyText[2].toLowerCase()];
    if (m) {
      const yr = dmyText[3].length === 2 ? `20${dmyText[3]}` : dmyText[3];
      return `${yr}-${m}-${dmyText[1].padStart(2, "0")}`;
    }
  }
  return "";
}

export function extractBankRefAndParty(narration: string, explicitRef = ""): { refNo: string; suggestedParty: string } {
  const txt = `${explicitRef} ${narration}`.replace(/\s+/g, " ").trim();
  let refNo = explicitRef.trim();

  if (!refNo) {
    const refPatterns = [
      /\b(?:UTR|RRN|CHQ|REF|TXN)[:\s/-]*([A-Z0-9]{6,22})\b/i,
      /\b((?:NEFT|RTGS|IMPS|IFT|ACH|NACH)[-/][A-Z0-9]{6,20})\b/i,
      /\bUPI\/([0-9]{9,14})\b/i,
      /\b([A-Z]{4}[0-9]{10,16})\b/,
      /\b([0-9]{10,16})\b/,
    ];
    for (const re of refPatterns) {
      const m = txt.match(re);
      if (m?.[1]) {
        refNo = m[1].toUpperCase();
        break;
      }
    }
  }

  let suggestedParty = "";
  const upiMatch = txt.match(/UPI[-/](?:CR|DR)?[-/]?[0-9]*[-/]?([A-Za-z][A-Za-z0-9 &._-]{2,40})/i);
  const neftMatch = txt.match(/(?:NEFT|RTGS|IMPS)[-/](?:CR|DR)?[-/]?[A-Z0-9]+[-/]([A-Za-z][A-Za-z0-9 &._-]{2,40})/i);
  const toByMatch = txt.match(/\b(?:TO|BY)\s+([A-Z][A-Za-z0-9 &._-]{2,36})/);
  if (upiMatch?.[1]) suggestedParty = upiMatch[1].replace(/[/-]+$/, "").trim();
  else if (neftMatch?.[1]) suggestedParty = neftMatch[1].replace(/[/-]+$/, "").trim();
  else if (toByMatch?.[1]) suggestedParty = toByMatch[1].trim();

  return { refNo, suggestedParty };
}

const RBI_BANK_PATTERNS: Array<[string, RegExp]> = [
  // 12 Public Sector Banks (PSBs)
  ["State Bank of India (SBI)", /\bSTATE BANK OF INDIA\b|\bSBIN0|\bSBI\b/],
  ["Punjab National Bank (PNB)", /\bPUNJAB NATIONAL BANK\b|\bPUNJAB NATIONAL\b|\bPUNB0|\bPNB\b/],
  ["Bank of Baroda (BOB)", /\bBANK OF BARODA\b|\bBARB0|\bBOB\b/],
  ["Canara Bank", /\bCANARA BANK\b|\bCNRB0/],
  ["Union Bank of India", /\bUNION BANK OF INDIA\b|\bUNION BANK\b|\bUBIN0/],
  ["Central Bank of India", /\bCENTRAL BANK OF INDIA\b|\bCBIN0/],
  ["Bank of India (BOI)", /\bBANK OF INDIA\b|\bBKID0/],
  ["Indian Bank", /\bINDIAN BANK\b|\bIDIB0|\bALLA0/],
  ["Indian Overseas Bank (IOB)", /\bINDIAN OVERSEAS BANK\b|\bIOBA0|\bIOB\b/],
  ["UCO Bank", /\bUCO BANK\b|\bUCBA0/],
  ["Bank of Maharashtra", /\bBANK OF MAHARASHTRA\b|\bMAHB0/],
  ["Punjab & Sind Bank", /\bPUNJAB\s*(?:&|AND)\s*SIND BANK\b|\bPSIB0/],
  // Major Private Sector Banks
  ["HDFC Bank", /\bHDFC BANK\b|\bHDFC\b|HDFC0/],
  ["ICICI Bank", /\bICICI BANK\b|\bICIC0/],
  ["Axis Bank", /\bAXIS BANK\b|\bUTIB0/],
  ["Kotak Mahindra Bank", /\bKOTAK MAHINDRA\b|\bKOTAK\b|\bKKBK0/],
  ["IndusInd Bank", /\bINDUSIND BANK\b|\bINDUSIND\b|\bINDB0/],
  ["Yes Bank", /\bYES BANK\b|\bYESB0/],
  ["IDFC First Bank", /\bIDFC FIRST\b|\bIDFC\b|\bIDFB0/],
  ["Federal Bank", /\bFEDERAL BANK\b|\bFDRL0/],
  ["South Indian Bank", /\bSOUTH INDIAN BANK\b|\bSIBL0/],
  ["Karnataka Bank", /\bKARNATAKA BANK\b|\bKARB0/],
  ["Karur Vysya Bank", /\bKARUR VYSYA\b|\bKVBL0/],
  ["City Union Bank", /\bCITY UNION BANK\b|\bCIUB0/],
  ["Tamilnad Mercantile Bank", /\bTAMILNAD MERCANTILE\b|\bTMBL0/],
  ["RBL Bank", /\bRBL BANK\b|\bRATNAKAR BANK\b|\bRATN0/],
  ["Bandhan Bank", /\bBANDHAN BANK\b|\bBDBL0/],
  ["DCB Bank", /\bDCB BANK\b|\bDCBL0/],
  ["Dhanlaxmi Bank", /\bDHANLAXMI BANK\b|\bDLXB0/],
  ["CSB Bank", /\bCSB BANK\b|\bCATHOLIC SYRIAN\b|\bCSBK0/],
  ["Jammu & Kashmir Bank", /\bJAMMU\s*(?:&|AND)\s*KASHMIR BANK\b|\bJ&K BANK\b|\bJAKA0/],
  ["IDBI Bank", /\bIDBI BANK\b|\bIBKL0/],
  // Small Finance, Payment, Co-op & Foreign Banks in India
  ["AU Small Finance Bank", /\bAU SMALL FINANCE\b|\bAUBL0/],
  ["Equitas Small Finance Bank", /\bEQUITAS SMALL FINANCE\b|\bESFB0/],
  ["Ujjivan Small Finance Bank", /\bUJJIVAN SMALL FINANCE\b|\bUJVN0/],
  ["Jana Small Finance Bank", /\bJANA SMALL FINANCE\b|\bJSFB0/],
  ["Utkarsh Small Finance Bank", /\bUTKARSH SMALL FINANCE\b|\bUTKS0/],
  ["Suryoday Small Finance Bank", /\bSURYODAY SMALL FINANCE\b|\bSURY0/],
  ["ESAF Small Finance Bank", /\bESAF SMALL FINANCE\b|\bESMF0/],
  ["Airtel Payments Bank", /\bAIRTEL PAYMENTS BANK\b|\bAIRP0/],
  ["India Post Payments Bank", /\bINDIA POST PAYMENTS BANK\b|\bIPOS0/],
  ["Saraswat Co-op Bank", /\bSARASWAT\b|\bSRCB0/],
  ["Cosmos Co-op Bank", /\bCOSMOS\b|\bCOSB0/],
  ["DBS Bank India", /\bDBS BANK\b|\bDBSS0/],
  ["HSBC India", /\bHSBC\b|\bHSBC0/],
  ["Standard Chartered Bank", /\bSTANDARD CHARTERED\b|\bSCBL0/],
  ["Citibank India", /\bCITIBANK\b|\bCITI0/],
];

export function detectIndianBankName(text: string, hint = ""): string {
  const hay = `${hint}\n${text.slice(0, 4000)}`.toUpperCase();
  for (const [name, re] of RBI_BANK_PATTERNS) {
    if (re.test(hay)) return name;
  }
  return hint.trim() || "Universal Indian Bank";
}

function parseCleanMoneyWithSide(val: string | undefined): { amount: number; side: "DR" | "CR" | "" } {
  if (!val) return { amount: 0, side: "" };
  const upper = val.toUpperCase();
  const side: "DR" | "CR" | "" = /\bCR\b|\(CR\)/.test(upper)
    ? "CR"
    : /\bDR\b|\(DR\)/.test(upper)
    ? "DR"
    : "";
  const cleaned = val
    .replace(/\((?:CR|DR)\)/gi, "")
    .replace(/\b(?:CR|DR)\b/gi, "")
    .replace(/[₹,\sRsINR()]/gi, "")
    .trim();
  if (!cleaned || cleaned === "-" || cleaned === "--") return { amount: 0, side };
  const n = Math.abs(Number(cleaned));
  return { amount: Number.isFinite(n) && n > 0 ? Number(n.toFixed(2)) : 0, side };
}

function parseCleanMoney(val: string | undefined): number {
  return parseCleanMoneyWithSide(val).amount;
}

function splitCsvLine(line: string): string[] {
  const cols: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if ((ch === "," || ch === "\t" || ch === ";") && !inQuotes) {
      cols.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

/**
 * Minimal pure-Node XLSX reader using built-in zlib (handles PKZIP DEFLATE entries for sharedStrings + worksheets).
 */
function extractXlsxGrid(buffer: Buffer): string[][] {
  const entries = new Map<string, Buffer>();
  let pos = 0;
  while (pos + 30 < buffer.length) {
    if (buffer.readUInt32LE(pos) !== 0x04034b50) break;
    const method = buffer.readUInt16LE(pos + 8);
    const compSize = buffer.readUInt32LE(pos + 18);
    const nameLen = buffer.readUInt16LE(pos + 26);
    const extraLen = buffer.readUInt16LE(pos + 28);
    const nameStart = pos + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = buffer.toString("utf8", nameStart, nameStart + nameLen);
    if (compSize > 0 && dataStart + compSize <= buffer.length) {
      const slice = buffer.subarray(dataStart, dataStart + compSize);
      try {
        const content = method === 8 ? inflateRawSync(slice) : slice;
        entries.set(name, content);
      } catch {
        // skip corrupted zip chunk
      }
      pos = dataStart + compSize;
    } else {
      // Fallback search next PK header if data descriptor bit is set
      const nextSig = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), nameStart + nameLen);
      if (nextSig < 0) break;
      pos = nextSig;
    }
  }

  const sharedStringsXml = entries.get("xl/sharedStrings.xml")?.toString("utf8") || "";
  const sharedStrings: string[] = [];
  if (sharedStringsXml) {
    const siMatches = sharedStringsXml.match(/<si>[\s\S]*?<\/si>/g) || [];
    for (const si of siMatches) {
      const texts = Array.from(si.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)).map((m) =>
        m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      );
      sharedStrings.push(texts.join(""));
    }
  }

  const sheetKey =
    Array.from(entries.keys()).find((k) => /^xl\/worksheets\/sheet1\.xml$/i.test(k)) ||
    Array.from(entries.keys()).find((k) => /^xl\/worksheets\/sheet.*\.xml$/i.test(k));
  const sheetXml = sheetKey ? entries.get(sheetKey)?.toString("utf8") || "" : "";
  if (!sheetXml) return [];

  const grid: string[][] = [];
  const rowMatches = sheetXml.match(/<row\b[^>]*>[\s\S]*?<\/row>/g) || [];
  for (const rowXml of rowMatches) {
    const rowCells: string[] = [];
    const cellMatches = rowXml.match(/<c\b[^>]*>[\s\S]*?<\/c>/g) || [];
    for (const cXml of cellMatches) {
      const refMatch = cXml.match(/r="([A-Z]+)[0-9]+"/);
      let colIdx = rowCells.length;
      if (refMatch?.[1]) {
        colIdx = 0;
        for (const ch of refMatch[1]) {
          colIdx = colIdx * 26 + (ch.charCodeAt(0) - 64);
        }
        colIdx = Math.max(0, colIdx - 1);
      }
      while (rowCells.length < colIdx) rowCells.push("");

      const isShared = /t="s"/.test(cXml);
      const inlineText = cXml.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>[\s\S]*?<\/is>/)?.[1];
      const vText = cXml.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? "";
      let val = inlineText !== undefined ? inlineText : vText;
      if (isShared && vText !== "") {
        val = sharedStrings[Number(vText)] ?? vText;
      }
      rowCells[colIdx] = String(val || "").replace(/&amp;/g, "&").trim();
    }
    if (rowCells.some((c) => c !== "")) grid.push(rowCells);
  }
  return grid;
}

/**
 * Extracts text lines from PDF streams (including FlateDecode compressed streams built into Indian bank e-statements).
 */
function extractPdfTextLines(buffer: Buffer): string[] {
  const latin = buffer.toString("latin1");
  const textChunks: string[] = [];

  // Extract FlateDecode streams
  const streamRegex = /<<([\s\S]*?)>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(latin)) !== null) {
    const dict = match[1];
    const bodyLatin = match[2];
    let decoded = bodyLatin;
    if (/\/FlateDecode/.test(dict)) {
      try {
        const rawBytes = Buffer.from(bodyLatin, "latin1");
        decoded = inflateSync(rawBytes).toString("latin1");
      } catch {
        continue;
      }
    }
    if (/BT[\s\S]*?ET/.test(decoded) || /\([^\)]+\)\s*T[jJ]/i.test(decoded) || /\]\s*TJ/.test(decoded)) {
      const blocks = decoded.split(/\bBT\b[\s\S]{0,40}?|\bET\b/g);
      for (const block of blocks) {
        const linesInBlock = block.split(/\r?\n|\bT\*|\bT[dDm]\b/);
        let rowBuf = "";
        for (const seg of linesInBlock) {
          const literals = Array.from(seg.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)).map((m) =>
            m[1].replace(/\\([()\\])/g, "$1")
          );
          const lineText = literals.join(" ").replace(/\s+/g, " ").trim();
          if (!lineText) continue;
          // If line starts with a new Indian date, flush previous row and start fresh row
          if (/^\d{1,2}[-/\s][A-Za-z0-9]{2,4}[-/\s,]\d{2,4}/.test(lineText) && rowBuf) {
            textChunks.push(rowBuf);
            rowBuf = lineText;
          } else {
            rowBuf += (rowBuf ? " | " : "") + lineText;
          }
        }
        if (rowBuf) textChunks.push(rowBuf);
      }
    }
  }

  // Fallback raw parentheses text if uncompressed PDF
  if (textChunks.length < 3) {
    const rawLines = latin.split(/\r?\n/).filter((l) => /\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4}/.test(l));
    textChunks.push(...rawLines);
  }
  return textChunks.map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/**
 * Parses HTML/XML bank tables exported as `.xls` by SBI / HDFC / Canara / PNB portals.
 */
function extractHtmlTableGrid(htmlText: string): string[][] {
  const rows: string[][] = [];
  const trMatches = htmlText.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
  for (const tr of trMatches) {
    const cells = Array.from(tr.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)).map((m) =>
      m[1].replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim()
    );
    if (cells.some(Boolean)) rows.push(cells);
  }
  return rows;
}

function parseTabularGrid(grid: string[][], bankName: string): ParsedBankTxn[] {
  const txns: ParsedBankTxn[] = [];
  let dateCol = -1;
  let descCol = -1;
  let refCol = -1;
  let drCol = -1;
  let crCol = -1;
  let amtCol = -1;
  let typeCol = -1;

  for (const row of grid) {
    const lower = row.map((c) => c.toLowerCase());
    if (
      dateCol < 0 &&
      lower.some((c) => c.includes("date") || c.includes("txn dt") || c.includes("tran dt")) &&
      lower.some(
        (c) =>
          c.includes("narration") ||
          c.includes("particular") ||
          c.includes("perticular") ||
          c.includes("description") ||
          c.includes("remark") ||
          c.includes("detail")
      )
    ) {
      dateCol = lower.findIndex(
        (c) => c.includes("txn date") || c.includes("tran date") || c.includes("transaction date") || c.includes("value date") || c.includes("posting date") || c.includes("date") || c.includes("dt")
      );
      descCol = lower.findIndex(
        (c) =>
          c.includes("narration") ||
          c.includes("particular") ||
          c.includes("perticular") ||
          c.includes("description") ||
          c.includes("remark") ||
          c.includes("detail")
      );
      refCol = lower.findIndex((c) => c.includes("chq") || c.includes("ref") || c.includes("utr") || c.includes("cheque") || c.includes("instrument"));
      drCol = lower.findIndex((c) => c.includes("debit") || c.includes("withdrawal") || c.includes("withdrawl") || c === "dr" || c.includes("paid out"));
      crCol = lower.findIndex((c) => c.includes("credit") || c.includes("deposit") || c === "cr" || c.includes("paid in"));
      amtCol = lower.findIndex((c) => c === "amount" || c.includes("amount (inr)") || c.includes("amount(inr)") || c.includes("txn amount") || c.includes("transaction amount"));
      typeCol = lower.findIndex((c) => c.includes("dr/cr") || c.includes("dr / cr") || c.includes("cr/dr") || c === "type" || c === "d/c" || c.includes("txn type"));
      continue;
    }

    const dIdx = dateCol >= 0 ? dateCol : 0;
    const txnDate = normalizeIndianBankDate(row[dIdx] || "");
    if (!txnDate) continue;

    let debit = drCol >= 0 ? parseCleanMoney(row[drCol]) : 0;
    let credit = crCol >= 0 ? parseCleanMoney(row[crCol]) : 0;

    if (debit === 0 && credit === 0 && amtCol >= 0) {
      const parsed = parseCleanMoneyWithSide(row[amtCol]);
      const drcr = typeCol >= 0 ? (row[typeCol] || "").toUpperCase() : parsed.side;
      if (parsed.amount > 0) {
        if (/\bCR\b|CREDIT|DEPOSIT|\bC\b/i.test(drcr)) credit = parsed.amount;
        else debit = parsed.amount;
      }
    }

    if (debit === 0 && credit === 0 && drCol < 0 && crCol < 0) {
      const numericCols = row.slice(1).map(parseCleanMoney).filter((n) => n > 0);
      if (numericCols.length >= 2) {
        debit = numericCols[0];
      } else if (numericCols.length === 1) {
        debit = numericCols[0];
      }
    }

    if (debit === 0 && credit === 0) continue;
    const rawDesc = descCol >= 0 ? row[descCol] || "" : row.slice(1, 3).join(" ");
    const explicitRef = refCol >= 0 ? row[refCol] || "" : "";
    const { refNo, suggestedParty } = extractBankRefAndParty(rawDesc, explicitRef);
    const finalDesc = refNo && !rawDesc.includes(refNo) ? `${rawDesc} [Ref: ${refNo}]` : rawDesc;

    txns.push({
      txnDate,
      refNo,
      description: finalDesc.trim() || `${bankName} Entry`,
      suggestedParty,
      debit,
      credit,
      detectedBank: bankName,
    });
  }
  return txns;
}

export function parseUniversalIndianBankStatement(params: {
  fileName: string;
  buffer: Buffer;
  bankHint?: string;
}): { bankName: string; format: "PDF" | "CSV_EXCEL" | "IMAGE"; transactions: ParsedBankTxn[] } {
  const { fileName, buffer, bankHint = "" } = params;
  const lowerName = fileName.toLowerCase();
  const isImage = /\.(png|jpe?g|webp)$/i.test(lowerName);
  const isPdf = lowerName.endsWith(".pdf");
  const isXlsx = lowerName.endsWith(".xlsx");

  const sampleText = buffer.toString("latin1", 0, Math.min(buffer.length, 6000));
  const detectedBank = detectIndianBankName(sampleText, bankHint);

  if (isXlsx || (buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b)) {
    const grid = extractXlsxGrid(buffer);
    const bankName = detectIndianBankName(grid.slice(0, 12).flat().join(" "), bankHint);
    const txns = parseTabularGrid(grid, bankName);
    return { bankName, format: "CSV_EXCEL", transactions: txns };
  }

  if (!isPdf && !isImage) {
    const utfText = buffer.toString("utf8");
    if (/<tr[\s>]/i.test(utfText)) {
      const grid = extractHtmlTableGrid(utfText);
      const bankName = detectIndianBankName(utfText.slice(0, 4000), bankHint);
      return { bankName, format: "CSV_EXCEL", transactions: parseTabularGrid(grid, bankName) };
    }
    const grid = utfText
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map(splitCsvLine);
    const bankName = detectIndianBankName(utfText.slice(0, 4000), bankHint);
    return { bankName, format: "CSV_EXCEL", transactions: parseTabularGrid(grid, bankName) };
  }

  if (isPdf) {
    const lines = extractPdfTextLines(buffer);
    const bankName = detectIndianBankName(lines.slice(0, 30).join(" "), bankHint);
    const txns: ParsedBankTxn[] = [];

    for (const line of lines) {
      const dateMatch = line.match(/(\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4})/);
      if (!dateMatch) continue;
      const txnDate = normalizeIndianBankDate(dateMatch[1]);
      if (!txnDate) continue;

      // Capture numeric monetary amounts on the line (supports both 1,64,000.00 Indian commas and raw 164000.00)
      const amts = Array.from(
        line.matchAll(/\b((?:[0-9]{1,3}(?:,[0-9]{2,3})+|[0-9]+)\.[0-9]{2})\b/g)
      ).map((m) => Number(m[1].replace(/,/g, "")));
      if (amts.length === 0) continue;

      // Typically [debit, balance] or [credit, balance] or [debit, credit, balance]
      let debit = 0;
      let credit = 0;
      const isCreditHint = /\b(CR|CREDIT|BY\s+|DEPOSIT|NEFT[-\s]CR|IMPS[-\s]CR|UPI[-\s]CR|RECEIPT)\b/i.test(line);
      if (amts.length >= 3) {
        // When both withdrawal/deposit columns printed or amount + balance
        if (isCreditHint) credit = amts[amts.length - 2] > 0 ? amts[amts.length - 2] : amts[0];
        else debit = amts[0];
      } else if (amts.length === 2) {
        if (isCreditHint) credit = amts[0];
        else debit = amts[0];
      } else {
        if (isCreditHint) credit = amts[0];
        else debit = amts[0];
      }

      if (debit === 0 && credit === 0) continue;
      const cleanedNarr = line
        .replace(dateMatch[1], "")
        .replace(/\b(?:[0-9]{1,3}(?:,[0-9]{2,3})+|[0-9]+)\.[0-9]{2}\b/g, "")
        .replace(/\s*\|\s*/g, " ")
        .trim();
      const { refNo, suggestedParty } = extractBankRefAndParty(cleanedNarr);
      txns.push({
        txnDate,
        refNo,
        description: `${cleanedNarr}${refNo && !cleanedNarr.includes(refNo) ? ` [Ref: ${refNo}]` : ""}`,
        suggestedParty,
        debit,
        credit,
        detectedBank: bankName,
      });
    }

    return { bankName, format: "PDF", transactions: txns };
  }

  return { bankName: detectedBank, format: "IMAGE", transactions: [] };
}
