export interface ImportArchiveVector {
  model: string;
  dims: number;
  values: number[];
  /** Guaranteed 256-dim L2-normalized vector for HNSW-indexed pgvector search across all rows. */
  vec256?: number[];
  /** Optional 768-dim semantic vector when Ollama `nomic-embed-text:latest` is reachable. */
  vec768?: number[] | null;
}

export interface ImportArchiveDocument {
  schemaVersion: "1.0" | "2.0-jsonb-vector";
  referenceOnly: true;
  savedAt: string;
  source: "CONTAINER_IMPORT_API" | "PARSE_DOCUMENT_API" | "STUDIO_VOUCHER_SAVE" | "STUDIO_DOWNLOAD";
  docKind:
    | "CONTAINER_BUNDLE"
    | "BOE"
    | "INVOICE"
    | "PACKING_LIST"
    | "OTHER_INVOICE"
    | "BATCH_BILL"
    | "DOMESTIC_INVOICE"
    | "SALES_INVOICE_UPLOAD"
    | "PURCHASE_INVOICE_UPLOAD"
    | "CREDIT_NOTE_UPLOAD"
    | "DEBIT_NOTE_UPLOAD"
    | "JOURNAL_UPLOAD"
    | "EXCEL_BATCH";
  vector?: ImportArchiveVector;
  company: {
    id?: string | null;
    name: string;
    gstin?: string | null;
    matchReason?: string | null;
  };
  voucher?: {
    voucherType: string;
    voucherNumber?: string;
    postingDate?: string;
    effectiveDate?: string;
    dueDate?: string;
    supplierInvoiceNo?: string;
    supplierInvoiceDate?: string;
    currencyCode: string;
    exchangeRate: number;
    narration?: string;
  };
  boe?: {
    boeNo?: string;
    boeDate?: string;
    portCode?: string;
    challanNo?: string;
    cbicRate?: number;
    supplierName?: string;
    importerName?: string;
    importerGstin?: string;
    importerAddress?: string;
    totalAssessableValueInr: number;
    bcdInr: number;
    swsInr: number;
    caidcOrOtherDutyInr: number;
    fineInr: number;
    totalIgstInr: number;
    totalGstTaxableValueInr: number;
    totalDutyChallanInr: number;
    igstBreakdownByRate?: Array<{ gstRate: number; igstAmount: number }>;
  } | null;
  invoice?: {
    invoiceNo?: string;
    invoiceDate?: string;
    supplierName?: string;
    exporterAddress?: string;
    countryOfOrigin?: string;
    consigneeName?: string;
    consigneeGstin?: string;
    consigneeAddress?: string;
    currencyCode?: string;
    exchangeRate?: number;
    totalForex: number;
    totalBasicInr: number;
  } | null;
  packingList?: {
    containerNo?: string;
    blNo?: string;
    blDate?: string;
    portOfDischarge?: string;
    finalDestination?: string;
    cartons?: number;
    grossWeightKg?: number;
    fromPincode?: string;
    toPincode?: string;
    distanceKm?: number;
  } | null;
  items: Array<{
    sno: number;
    itemName: string;
    rawBoeDescription?: string;
    hsnCode: string;
    qty: number;
    unit: string;
    altQty?: number;
    altUnit?: string;
    rateForex: number;
    amountForex: number;
    txnAmountInr: number;
    boeAssessableValueInr?: number;
    bcdAmountInr?: number;
    swsAmountInr?: number;
    caidcOrOtherDutyInr?: number;
    gstTaxableValueInr?: number;
    gstRate: number;
    igstOrGstAmountInr?: number;
    godownName?: string;
    taxLedgerName?: string;
    purchaseOrSalesLedgerName?: string;
  }>;
  filesSummary?: Array<{
    fileName: string;
    role: string;
    sizeBytes?: number;
    summary?: string;
  }>;
  rawParsed?: {
    boeMeta?: Record<string, unknown> | null;
    invoiceMeta?: Record<string, unknown> | null;
    packingMeta?: Record<string, unknown> | null;
  };
  /** All extra / non-accounting PDF/image/Excel data retained in PostgreSQL jsonb for ML training. */
  extraUnstructured?: Record<string, unknown>;
}

export function serializeImportArchive(doc: ImportArchiveDocument): string {
  return JSON.stringify(doc, null, 2);
}

/**
 * Builds concise semantic text capturing ALL dates, IDs, parties, duties, ports & item descriptions
 * for vector embedding and future AI retrieval / model training.
 */
export function buildArchiveSearchableText(doc: ImportArchiveDocument): string {
  const parts: string[] = [
    `docKind=${doc.docKind}`,
    `company=${doc.company.name} gstin=${doc.company.gstin || ""}`,
  ];
  if (doc.boe) {
    parts.push(
      `BOE=${doc.boe.boeNo || ""} boeDate=${doc.boe.boeDate || ""} port=${doc.boe.portCode || ""} challan=${doc.boe.challanNo || ""} AV=${doc.boe.totalAssessableValueInr} BCD=${doc.boe.bcdInr} SWS=${doc.boe.swsInr} IGST=${doc.boe.totalIgstInr} gstTaxable=${doc.boe.totalGstTaxableValueInr}`
    );
  }
  if (doc.invoice) {
    parts.push(
      `INV=${doc.invoice.invoiceNo || ""} invDate=${doc.invoice.invoiceDate || ""} supplier=${doc.invoice.supplierName || ""} origin=${doc.invoice.countryOfOrigin || ""} cur=${doc.invoice.currencyCode || ""} fxTotal=${doc.invoice.totalForex} inrTotal=${doc.invoice.totalBasicInr}`
    );
  }
  if (doc.packingList) {
    parts.push(
      `PL container=${doc.packingList.containerNo || ""} bl=${doc.packingList.blNo || ""} blDate=${doc.packingList.blDate || ""} discharge=${doc.packingList.portOfDischarge || ""} dest=${doc.packingList.finalDestination || ""} cartons=${doc.packingList.cartons || 0} grossWt=${doc.packingList.grossWeightKg || 0}`
    );
  }
  for (const it of doc.items.slice(0, 80)) {
    parts.push(
      `item=${it.itemName} boeDesc=${it.rawBoeDescription || ""} hsn=${it.hsnCode} qty=${it.qty} ${it.unit} alt=${it.altQty || 0} ${it.altUnit || ""} txn=${it.txnAmountInr} taxable=${it.gstTaxableValueInr || 0} gst=${it.gstRate}%`
    );
  }
  return parts.join(" | ").slice(0, 7500);
}

/**
 * Deterministic L2-normalized local hashing vector fallback (guarantees a JSON vector even if Ollama is offline).
 */
export function computeLocalHashVector(text: string, dims = 256): number[] {
  const vec = new Array<number>(dims).fill(0);
  const clean = (text || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ");
  const tokens = clean.split(/\s+/).filter((t) => t.length >= 2);
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % dims;
    const sign = (h & 1) === 0 ? 1 : -1;
    vec[idx] += sign;
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0));
  if (norm > 0) {
    for (let i = 0; i < dims; i++) vec[i] = Number((vec[i] / norm).toFixed(6));
  }
  return vec;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Generates a semantic JSON float vector using local VPS Ollama `nomic-embed-text:latest` (768-dim),
 * falling back cleanly to a deterministic 256-dim L2-normalized local hash vector if Ollama is unreachable.
 */
export async function embedImportArchiveText(text: string): Promise<ImportArchiveVector> {
  const vec256 = computeLocalHashVector(text, 256);
  const ollamaUrl = (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
  const model = process.env.OLLAMA_EMBED_MODEL || "nomic-embed-text:latest";
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`${ollamaUrl}/api/embeddings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt: text.slice(0, 6000) }),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    if (res.ok) {
      const json = (await res.json()) as { embedding?: number[] };
      if (Array.isArray(json.embedding) && json.embedding.length >= 64) {
        const rounded = json.embedding.map((x) => Number(Number(x).toFixed(6)));
        return {
          model,
          dims: rounded.length,
          values: rounded,
          vec256,
          vec768: rounded.length === 768 ? rounded : null,
        };
      }
    }
  } catch {
    // Fallback below keeps import fast & non-blocking
  }
  return { model: "local-hash-256", dims: vec256.length, values: vec256, vec256, vec768: null };
}
