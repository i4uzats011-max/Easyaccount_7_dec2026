import QRCode from "qrcode";

export const UNIVERSAL_QR_PREFIX = "MYACC1:";

export interface UpiPaymentQrInput {
  upiId: string;
  payeeName: string;
  amount?: number;
  lockAmount?: boolean;
  invoiceNumber?: string;
  notePrefix?: string;
  currencyCode?: string;
}

export interface EInvoiceQrInput {
  irnNo?: string;
  irnSignedQr?: string;
  irnAckNo?: string;
  irnAckDate?: string;
  sellerGstin?: string | null;
  buyerGstin?: string;
  invoiceNumber: string;
  invoiceDate: string;
  grandTotal: number;
  mainHsn?: string;
  itemCount?: number;
}

export interface EwayBillQrInput {
  ewayBillNo?: string;
  ewayQrPayload?: string;
  sellerGstin?: string | null;
  ewayDate?: string;
  validUntil?: string;
  vehicleNo?: string;
  docNo?: string;
  distanceKm?: number | null;
}

export interface UniversalCompanyQrInput {
  sellerName: string;
  sellerGstin?: string | null;
  sellerPan?: string;
  sellerAddress?: string;
  sellerState?: string;
  sellerPincode?: string;
  sellerPhone?: string;
  sellerEmail?: string;
  sellerWebsite?: string;
  sellerUdyamNo?: string;
  bankHolderName?: string;
  bankName?: string;
  bankAccountNo?: string;
  bankIfsc?: string;
  bankBranch?: string;
  upiId?: string;
  upiPayeeName?: string;
  includeContact?: boolean;
  includeBank?: boolean;
  includeUpi?: boolean;
  includeItems?: boolean;
  publicShareId?: string;
  publicShareBaseUrl?: string;
  companyQrMode?: "smart_public_url" | "erp_json";
  invoiceNumber?: string;
  invoiceDate?: string;
  dueDate?: string;
  placeOfSupply?: string;
  currencyCode?: string;
  exchangeRate?: number;
  subtotal?: number;
  cgstTotal?: number;
  sgstTotal?: number;
  igstTotal?: number;
  cessTotal?: number;
  roundOff?: number;
  grandTotal?: number;
  ewayBillNo?: string;
  ewayValidUntil?: string;
  vehicleNo?: string;
  irnNo?: string;
  irnAckNo?: string;
  irnAckDate?: string;
  partyName?: string;
  partyGstin?: string;
  items?: Array<{
    name: string;
    hsnCode?: string;
    qty: number;
    unit: string;
    rate: number;
    gstPct: number;
    taxable: number;
  }>;
}

export interface ParsedUniversalQrInvoice {
  schema: "MYACC1";
  company: {
    name: string;
    gstin: string;
    pan: string;
    address: string;
    state: string;
    pincode: string;
    phone: string;
    email: string;
    website: string;
    udyamNo: string;
    bankHolderName: string;
    bankName: string;
    bankAccountNo: string;
    bankIfsc: string;
    bankBranch: string;
    upiId: string;
    upiPayeeName: string;
  };
  invoice: {
    invoiceNumber: string;
    invoiceDate: string;
    dueDate: string;
    placeOfSupply: string;
    currencyCode: string;
    exchangeRate: number;
    subtotal: number;
    cgstTotal: number;
    sgstTotal: number;
    igstTotal: number;
    cessTotal: number;
    roundOff: number;
    grandTotal: number;
    ewayBillNo: string;
    ewayValidUntil: string;
    vehicleNo: string;
    irnNo: string;
    irnAckNo: string;
    irnAckDate: string;
    partyName: string;
    partyGstin: string;
    totalItemCount: number;
    truncated: boolean;
  };
  items: Array<{
    name: string;
    hsnCode: string;
    qty: number;
    unit: string;
    rate: number;
    gstPct: number;
    taxable: number;
  }>;
  rawPayload: string;
}

function cleanStr(v?: string | null, max = 160): string {
  return (v || "").replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * Generates NPCI-compliant UPI payment URI scannable by GPay, PhonePe, Paytm, BHIM, etc.
 */
export function buildUpiPaymentUri(input: UpiPaymentQrInput): string {
  const pa = cleanStr(input.upiId, 100).replace(/\s+/g, "");
  if (!pa || !/^[\w.\-]{2,}@[a-zA-Z0-9.\-]{2,}$/.test(pa)) return "";
  // NPCI UPI is strictly INR-only: never generate a misleading ₹ QR for foreign-currency export invoices (USD/EUR/GBP)
  const rawCcy = (input.currencyCode || "INR").trim().toUpperCase();
  if (rawCcy !== "INR") return "";
  const pn = cleanStr(input.payeeName || "Business", 80);
  const noteParts = [cleanStr(input.notePrefix || "Inv", 20), cleanStr(input.invoiceNumber, 30)].filter(Boolean);
  const tn = noteParts.join(" ").slice(0, 50);

  const params = new URLSearchParams();
  params.set("pa", pa);
  params.set("pn", pn);
  if (input.lockAmount !== false && typeof input.amount === "number" && input.amount > 0) {
    params.set("am", input.amount.toFixed(2));
  }
  params.set("cu", "INR");
  if (tn) params.set("tn", tn);
  // NPCI UPI Linking Spec v1.6: use %20 for spaces and literal '@' in payee VPA
  return `upi://pay?${params.toString().replace(/\+/g, "%20").replace(/%40/gi, "@")}`;
}

/**
 * Builds QR #1 payload: GST e-Invoice IRN QR.
 * Returns the exact IRP-signed QR payload string whenever saved; never fakes a cryptographic signature.
 */
export function buildEInvoiceQrPayload(input: EInvoiceQrInput): {
  payload: string;
  isOfficialSigned: boolean;
  isImageDataUrl: boolean;
} {
  const signed = (input.irnSignedQr || "").trim();
  if (signed.startsWith("data:image/")) {
    return { payload: signed, isOfficialSigned: true, isImageDataUrl: true };
  }
  if (signed.length >= 20) {
    return { payload: signed, isOfficialSigned: true, isImageDataUrl: false };
  }
  const irn = cleanStr(input.irnNo, 80);
  if (irn) {
    return {
      payload: JSON.stringify({
        type: "EINV_REF",
        sg: cleanStr(input.sellerGstin, 20),
        bg: cleanStr(input.buyerGstin || "URP", 20),
        no: cleanStr(input.invoiceNumber, 24),
        dt: cleanStr(input.invoiceDate, 20),
        val: Number((input.grandTotal || 0).toFixed(2)),
        hsn: cleanStr(input.mainHsn, 12),
        cnt: input.itemCount ?? 0,
        irn,
        ack: cleanStr(input.irnAckNo, 30),
        adt: cleanStr(input.irnAckDate, 30),
      }),
      isOfficialSigned: false,
      isImageDataUrl: false,
    };
  }
  return { payload: "", isOfficialSigned: false, isImageDataUrl: false };
}

/**
 * Builds QR #2 payload: Official NIC E-Way Bill QR format (`EWBNO/GSTIN/DATE`).
 */
export function buildEwayBillQrPayload(input: EwayBillQrInput): {
  payload: string;
  isOfficialPortal: boolean;
  isImageDataUrl: boolean;
} {
  const raw = (input.ewayQrPayload || "").trim();
  if (raw.startsWith("data:image/")) {
    return { payload: raw, isOfficialPortal: true, isImageDataUrl: true };
  }
  if (raw.length >= 10) {
    return { payload: raw, isOfficialPortal: true, isImageDataUrl: false };
  }
  const ewbNo = (input.ewayBillNo || "").replace(/\s+/g, "").trim();
  if (!ewbNo) return { payload: "", isOfficialPortal: false, isImageDataUrl: false };
  const gstin = cleanStr(input.sellerGstin || "URP", 20);
  const dt = cleanStr(input.ewayDate || "", 28) || new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  return {
    payload: `${ewbNo}/${gstin}/${dt}`,
    isOfficialPortal: false,
    isImageDataUrl: false,
  };
}

function round2(n?: number): number {
  return Number((Number(n || 0) || 0).toFixed(2));
}

/**
 * Builds QR #4 payload (Universal Company + Payment + Invoice + NanoID Public Link QR).
 * - In "smart_public_url" mode (when a publicShareId is set): encodes `https://<origin>/i/<nanoId>` so
 *   ANY camera / Chrome / browser scanner opens the full Company Card + Bank + UPI Pay button + Re-download PDF,
 *   AND our ERP fetches `/api/public/invoice/<nanoId>` for instant 1-click zero-OCR auto-entry!
 * - In "erp_json" mode: encodes compact `MYACC1:{...}` JSON for offline/air-gapped QR-to-ERP auto-import
 *   (also embeds `nid` NanoID so users can re-download online anytime!).
 */
export function buildUniversalCompanyInvoiceQrPayload(input: UniversalCompanyQrInput): string {
  const shareId = cleanStr(input.publicShareId, 32);
  const baseUrl = cleanStr(input.publicShareBaseUrl || "", 120).replace(/\/+$/, "");
  if (input.companyQrMode === "smart_public_url" && shareId && baseUrl) {
    return `${baseUrl}/i/${encodeURIComponent(shareId)}`;
  }

  const c: Record<string, string> = {
    n: cleanStr(input.sellerName, 64),
  };
  if (input.sellerGstin) c.g = cleanStr(input.sellerGstin, 20).toUpperCase();
  if (input.sellerPan) c.p = cleanStr(input.sellerPan, 12).toUpperCase();
  if (input.sellerAddress) c.a = cleanStr(input.sellerAddress, 110);
  if (input.sellerState) c.st = cleanStr(input.sellerState, 32);
  if (input.sellerPincode) c.pin = cleanStr(input.sellerPincode, 10);
  if (input.includeContact !== false) {
    if (input.sellerPhone) c.ph = cleanStr(input.sellerPhone, 28);
    if (input.sellerEmail) c.em = cleanStr(input.sellerEmail, 60);
    if (input.sellerWebsite) c.w = cleanStr(input.sellerWebsite, 60);
    if (input.sellerUdyamNo) c.ud = cleanStr(input.sellerUdyamNo, 30);
  }
  if (input.includeBank !== false) {
    if (input.bankHolderName) c.bh = cleanStr(input.bankHolderName, 50);
    if (input.bankName) c.bn = cleanStr(input.bankName, 40);
    if (input.bankAccountNo) c.ac = cleanStr(input.bankAccountNo, 30);
    if (input.bankIfsc) c.if = cleanStr(input.bankIfsc, 16).toUpperCase();
    if (input.bankBranch) c.br = cleanStr(input.bankBranch, 36);
  }
  if (input.includeUpi !== false && input.upiId) {
    c.upi = cleanStr(input.upiId, 80);
    if (input.upiPayeeName) c.upn = cleanStr(input.upiPayeeName, 48);
  }

  const allItems = input.includeItems !== false && Array.isArray(input.items) ? input.items : [];
  const compactItems: Array<[string, string, number, string, number, number, number]> = allItems.map((it) => [
    cleanStr(it.name, 48),
    cleanStr(it.hsnCode, 10),
    Number(Number(it.qty || 0).toFixed(4)),
    cleanStr(it.unit || "PCS", 8),
    Number(Number(it.rate || 0).toFixed(4)),
    Number(Number(it.gstPct || 0).toFixed(2)),
    round2(it.taxable),
  ]);

  const invMeta: Record<string, string | number | boolean> = {
    no: cleanStr(input.invoiceNumber, 30),
    dt: cleanStr(input.invoiceDate, 16),
    due: cleanStr(input.dueDate, 16),
    pos: cleanStr(input.placeOfSupply, 32),
    cur: cleanStr(input.currencyCode || "INR", 6).toUpperCase(),
    fx: Number((input.exchangeRate || 1).toFixed(4)),
    sub: round2(input.subtotal),
    cg: round2(input.cgstTotal),
    sg: round2(input.sgstTotal),
    ig: round2(input.igstTotal),
    cs: round2(input.cessTotal),
    ro: round2(input.roundOff),
    gt: round2(input.grandTotal),
    cnt: allItems.length,
  };
  if (input.partyName) invMeta.pn = cleanStr(input.partyName, 48);
  if (input.partyGstin) invMeta.pg = cleanStr(input.partyGstin, 20).toUpperCase();
  if (input.ewayBillNo) invMeta.ewb = cleanStr(input.ewayBillNo, 20);
  if (input.ewayValidUntil) invMeta.ewv = cleanStr(input.ewayValidUntil, 24);
  if (input.vehicleNo) invMeta.veh = cleanStr(input.vehicleNo, 16).toUpperCase();
  if (input.irnNo) invMeta.irn = cleanStr(input.irnNo, 68);
  if (input.irnAckNo) invMeta.ack = cleanStr(input.irnAckNo, 28);
  if (input.irnAckDate) invMeta.adt = cleanStr(input.irnAckDate, 24);
  if (shareId) invMeta.nid = shareId;

  // Keep payload comfortably within reliable QR Version <= 32 byte limits (~1,800 bytes)
  const MAX_QR_BYTES = 1800;
  let kept = compactItems.slice();
  let truncated = false;
  let out = `${UNIVERSAL_QR_PREFIX}${JSON.stringify({ v: 1, c, i: invMeta, it: kept })}`;
  while (out.length > MAX_QR_BYTES && kept.length > 0) {
    kept = kept.slice(0, kept.length - 1);
    truncated = true;
    invMeta.tr = true;
    out = `${UNIVERSAL_QR_PREFIX}${JSON.stringify({ v: 1, c, i: invMeta, it: kept })}`;
  }
  if (out.length > MAX_QR_BYTES && truncated) {
    // Strip verbose fields if still dense
    delete c.a;
    out = `${UNIVERSAL_QR_PREFIX}${JSON.stringify({ v: 1, c, i: invMeta, it: kept })}`;
  }
  return out;
}

/**
 * Validates and parses a decoded `MYACC1:{...}` Universal QR payload.
 */
export function parseUniversalInvoiceQrPayload(raw: string): ParsedUniversalQrInvoice | null {
  const txt = (raw || "").trim();
  const idx = txt.indexOf(UNIVERSAL_QR_PREFIX);
  if (idx === -1) return null;
  const jsonStart = idx + UNIVERSAL_QR_PREFIX.length;
  const slice = txt.slice(jsonStart).trim();

  // Handle trailing PDF/text characters cleanly by brace-matching the root object
  let parsedObj: Record<string, unknown> | null = null;
  try {
    parsedObj = JSON.parse(slice) as Record<string, unknown>;
  } catch {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = 0; i < slice.length; i++) {
      const ch = slice[i];
      if (esc) {
        esc = false;
        continue;
      }
      if (ch === "\\" && inStr) {
        esc = true;
        continue;
      }
      if (ch === '"') inStr = !inStr;
      else if (!inStr) {
        if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) {
            try {
              parsedObj = JSON.parse(slice.slice(0, i + 1)) as Record<string, unknown>;
            } catch {
              return null;
            }
            break;
          }
        }
      }
    }
  }
  if (!parsedObj || typeof parsedObj !== "object") return null;

  const c = (parsedObj.c as Record<string, unknown> | undefined) ?? {};
  const inv = (parsedObj.i as Record<string, unknown> | undefined) ?? {};
  const rawItems = Array.isArray(parsedObj.it) ? parsedObj.it : [];
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };

  const items = rawItems
    .filter((row): row is unknown[] => Array.isArray(row) && row.length >= 1)
    .map((row) => ({
      name: str(row[0]),
      hsnCode: str(row[1]),
      qty: num(row[2]),
      unit: str(row[3]) || "PCS",
      rate: num(row[4]),
      gstPct: num(row[5]),
      taxable: num(row[6]),
    }))
    .filter((it) => it.name.length > 0);

  if (!str(c.n) && !str(inv.no)) return null;

  return {
    schema: "MYACC1",
    company: {
      name: str(c.n),
      gstin: str(c.g).toUpperCase(),
      pan: str(c.p).toUpperCase() || (str(c.g).length === 15 ? str(c.g).slice(2, 12).toUpperCase() : ""),
      address: str(c.a),
      state: str(c.st),
      pincode: str(c.pin),
      phone: str(c.ph),
      email: str(c.em),
      website: str(c.w),
      udyamNo: str(c.ud),
      bankHolderName: str(c.bh),
      bankName: str(c.bn),
      bankAccountNo: str(c.ac),
      bankIfsc: str(c.if).toUpperCase(),
      bankBranch: str(c.br),
      upiId: str(c.upi),
      upiPayeeName: str(c.upn),
    },
    invoice: {
      invoiceNumber: str(inv.no),
      invoiceDate: str(inv.dt),
      dueDate: str(inv.due),
      placeOfSupply: str(inv.pos),
      currencyCode: str(inv.cur).toUpperCase() || "INR",
      exchangeRate: num(inv.fx) > 0 ? num(inv.fx) : 1,
      subtotal: num(inv.sub),
      cgstTotal: num(inv.cg),
      sgstTotal: num(inv.sg),
      igstTotal: num(inv.ig),
      cessTotal: num(inv.cs),
      roundOff: num(inv.ro),
      grandTotal: num(inv.gt),
      ewayBillNo: str(inv.ewb),
      ewayValidUntil: str(inv.ewv),
      vehicleNo: str(inv.veh).toUpperCase(),
      irnNo: str(inv.irn),
      irnAckNo: str(inv.ack),
      irnAckDate: str(inv.adt),
      partyName: str(inv.pn),
      partyGstin: str(inv.pg).toUpperCase(),
      totalItemCount: num(inv.cnt) || items.length,
      truncated: Boolean(inv.tr),
    },
    items,
    rawPayload: txt.slice(idx),
  };
}

/**
 * Extracts a public NanoID invoice link (`/i/<nanoId>`) from any scanned QR text or pasted URL.
 */
export function extractNanoIdFromQrOrUrl(raw: string): string | null {
  const txt = (raw || "").trim();
  if (!txt) return null;
  const match = txt.match(/\/i\/([A-Za-z0-9_-]{8,32})(?:[/?#\s]|$)/);
  if (match?.[1]) return match[1];
  const parsed = parseUniversalInvoiceQrPayload(txt);
  if (parsed?.rawPayload) {
    const nidMatch = parsed.rawPayload.match(/"nid"\s*:\s*"([A-Za-z0-9_-]{8,32})"/);
    if (nidMatch?.[1]) return nidMatch[1];
  }
  return null;
}

/**
 * Generates a crisp PNG data URL QR code (works in both browser & Node.js server/scripts).
 */
export async function generateQrDataUrl(
  payload: string,
  options?: { width?: number; margin?: number; dark?: string; light?: string }
): Promise<string> {
  const txt = (payload || "").trim();
  if (!txt) return "";
  if (txt.startsWith("data:image/")) return txt;
  const ecl = txt.length > 900 ? "L" : txt.length > 350 ? "M" : "M";
  try {
    return await QRCode.toDataURL(txt, {
      width: options?.width ?? 280,
      margin: options?.margin ?? 1,
      errorCorrectionLevel: ecl,
      color: {
        dark: options?.dark ?? "#0f172a",
        light: options?.light ?? "#ffffff",
      },
    });
  } catch {
    return "";
  }
}

/**
 * Attempts to extract a `MYACC1:` payload directly from a PDF file's embedded metadata/keywords
 * (zero-OCR, millisecond extraction for invoices exported by this software!).
 */
export function extractUniversalQrFromPdfText(rawPdfText: string): ParsedUniversalQrInvoice | null {
  if (!rawPdfText) return null;
  const direct = parseUniversalInvoiceQrPayload(rawPdfText);
  if (direct) return direct;

  // Handle PDF hex/escaped strings inside Info dictionary Keywords / Subject
  const unescaped = rawPdfText
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\");
  return parseUniversalInvoiceQrPayload(unescaped);
}

/**
 * Client-side decoder: scans an uploaded PNG/JPG/WEBP invoice image (or PDF metadata)
 * using jsQR on multiple cropped regions (full image + bottom footer strip + top-right + quadrants)
 * so invoices containing up to 4 QR codes still locate and parse `MYACC1:` accurately!
 */
export async function decodeUniversalQrFromFile(file: File): Promise<{
  parsed: ParsedUniversalQrInvoice | null;
  allQrTexts: string[];
  source: "PDF_METADATA" | "IMAGE_QR" | "TEXT" | "NONE";
}> {
  const name = (file.name || "").toLowerCase();
  if (name.endsWith(".pdf") || file.type === "application/pdf") {
    const buf = new Uint8Array(await file.arrayBuffer());
    let latin = "";
    for (let i = 0; i < buf.length; i += 8192) {
      latin += String.fromCharCode(...buf.subarray(i, i + 8192));
    }
    const parsed = extractUniversalQrFromPdfText(latin);
    if (parsed) {
      return { parsed, allQrTexts: [parsed.rawPayload], source: "PDF_METADATA" };
    }
    return { parsed: null, allQrTexts: [], source: "NONE" };
  }

  if (name.endsWith(".txt") || name.endsWith(".json") || file.type.startsWith("text/")) {
    const txt = await file.text();
    const parsed = parseUniversalInvoiceQrPayload(txt);
    return { parsed, allQrTexts: txt.trim() ? [txt.trim()] : [], source: parsed ? "TEXT" : "NONE" };
  }

  if (typeof window === "undefined" || !file.type.startsWith("image/")) {
    return { parsed: null, allQrTexts: [], source: "NONE" };
  }

  const jsQR = (await import("jsqr")).default;
  const imgUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not load image for QR scanning"));
      el.src = imgUrl;
    });

    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const regions: Array<{ sx: number; sy: number; sw: number; sh: number; scale?: number }> = [
      { sx: 0, sy: 0, sw: w, sh: h },
      // Footer strips & quadrants (where the 4-QR suite sits)
      { sx: 0, sy: Math.floor(h * 0.55), sw: w, sh: Math.ceil(h * 0.45) },
      { sx: Math.floor(w * 0.5), sy: Math.floor(h * 0.55), sw: Math.ceil(w * 0.5), sh: Math.ceil(h * 0.45) },
      { sx: 0, sy: Math.floor(h * 0.55), sw: Math.ceil(w * 0.5), sh: Math.ceil(h * 0.45) },
      { sx: Math.floor(w * 0.5), sy: 0, sw: Math.ceil(w * 0.5), sh: Math.ceil(h * 0.45) },
      { sx: 0, sy: 0, sw: Math.ceil(w * 0.5), sh: Math.ceil(h * 0.45) },
      // Narrow footer 4-column tiles
      { sx: Math.floor(w * 0.65), sy: Math.floor(h * 0.65), sw: Math.ceil(w * 0.35), sh: Math.ceil(h * 0.35) },
      { sx: Math.floor(w * 0.4), sy: Math.floor(h * 0.65), sw: Math.ceil(w * 0.35), sh: Math.ceil(h * 0.35) },
      { sx: Math.floor(w * 0.2), sy: Math.floor(h * 0.65), sw: Math.ceil(w * 0.35), sh: Math.ceil(h * 0.35) },
      { sx: 0, sy: Math.floor(h * 0.65), sw: Math.ceil(w * 0.35), sh: Math.ceil(h * 0.35) },
    ];

    const found = new Set<string>();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { parsed: null, allQrTexts: [], source: "NONE" };

    for (const r of regions) {
      if (r.sw <= 20 || r.sh <= 20) continue;
      const targetMax = 1400;
      const ratio = Math.min(2, targetMax / Math.max(r.sw, r.sh));
      canvas.width = Math.max(1, Math.round(r.sw * ratio));
      canvas.height = Math.max(1, Math.round(r.sh * ratio));
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, r.sx, r.sy, r.sw, r.sh, 0, 0, canvas.width, canvas.height);
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: "dontInvert" });
      if (code?.data) {
        found.add(code.data);
        const parsed = parseUniversalInvoiceQrPayload(code.data);
        if (parsed) {
          return { parsed, allQrTexts: Array.from(found), source: "IMAGE_QR" };
        }
      }
    }

    const texts = Array.from(found);
    return { parsed: null, allQrTexts: texts, source: texts.length > 0 ? "IMAGE_QR" : "NONE" };
  } finally {
    URL.revokeObjectURL(imgUrl);
  }
}
