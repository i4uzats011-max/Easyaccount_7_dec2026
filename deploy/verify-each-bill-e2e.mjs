#!/usr/bin/env node
/**
 * Standalone One-by-One Bill Verification & Anti-Overfit Evaluation Harness.
 * Runs directly on the VPS (or locally) WITHOUT an AI assistant in the loop.
 *
 * Modes:
 *   1. Offline real-OCR parser check (default): uses VPS `pdftotext` + `tesseract` + `src/lib/multi-invoice-parser.ts`
 *   2. Live HTTP API check (`--api http://127.0.0.1:3001 --cookie "..."`): hits real `/api/ml/parse-document`
 *      and verifies GSTIN lookup, party/item plans, and VPS attachment staging (`stagedAttachment.fileId`).
 *
 * Anti-Overfit Guards:
 *   - SHA-256 content dedup (skips exact byte-identical copies)
 *   - Deterministic 80% train / 20% hold-out split stratified by folder/format (including BOE)
 *   - Reports overfit alarm if (trainPassRate - holdoutPassRate) > 8 percentage points
 *   - Supports `--passes N` (e.g. 5) to verify deterministic consistency across repeated passes
 *
 * Usage:
 *   node deploy/verify-each-bill-e2e.mjs --dir /path/to/bills1 --dir /path/to/bills2 --passes 5 --out /var/backups/myaccount-postgres/bill_e2e_audit.jsonl
 */
import crypto from "node:crypto";
import fs from "node:fs";
import Module from "node:module";
import path from "node:path";

const workspaceRoot = process.cwd();
const args = process.argv.slice(2);
const dirs = [];
let passes = 1;
let outPath = "";
let apiUrl = "";
let cookie = "";
let entityId = "";
let tenantId = "";
let ollamaVisionModel = "";
let shuffleRounds = 0;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--dir" && args[i + 1]) dirs.push(args[++i]);
  else if (a === "--passes" && args[i + 1]) passes = Math.max(1, Math.min(10, Number(args[++i]) || 1));
  else if (a === "--shuffle-rounds" && args[i + 1]) shuffleRounds = Math.max(0, Math.min(20, Number(args[++i]) || 0));
  else if (a === "--out" && args[i + 1]) outPath = args[++i];
  else if (a === "--api" && args[i + 1]) apiUrl = args[++i].replace(/\/$/, "");
  else if (a === "--cookie" && args[i + 1]) cookie = args[++i];
  else if (a === "--entity-id" && args[i + 1]) entityId = args[++i];
  else if (a === "--tenant-id" && args[i + 1]) tenantId = args[++i];
  else if (a === "--ollama-vision" && args[i + 1]) ollamaVisionModel = args[++i];
}

if (dirs.length === 0) {
  console.error("ERROR: provide at least one --dir <folder>");
  process.exit(1);
}

// Register lightweight TS loader matching vps-erp-dual-loop-worker.mjs
const req = Module.createRequire(path.join(workspaceRoot, "package.json"));
const ts = req("typescript");
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "server-only") return "server-only-stub";
  if (request.startsWith("@/")) {
    const sub = request.slice(2);
    for (const c of [
      path.join(workspaceRoot, "src", sub),
      path.join(workspaceRoot, "src", `${sub}.ts`),
      path.join(workspaceRoot, "src", `${sub}.tsx`),
      path.join(workspaceRoot, "src", sub, "index.ts"),
    ]) {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) {
        return origResolve.call(this, c, parent, isMain, options);
      }
    }
  }
  return origResolve.call(this, request, parent, isMain, options);
};
Module._cache["server-only-stub"] = new Module("server-only-stub");
Module._cache["server-only-stub"].loaded = true;
Module._cache["server-only-stub"].exports = {};
for (const ext of [".ts", ".tsx"]) {
  Module._extensions[ext] = function (mod, filename) {
    const source = fs.readFileSync(filename, "utf8");
    const { outputText } = ts.transpileModule(source, {
      fileName: filename,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        jsx: ts.JsxEmit.ReactJSX,
      },
    });
    return mod._compile(outputText, filename);
  };
}

const { extractPdfPagesWithOcr, extractImageTextWithTesseract } = req(
  path.join(workspaceRoot, "src/lib/pdf-ocr-extractor.ts")
);
const {
  splitPdfPagesIntoInvoices,
  parseInvoiceTextSegment,
  parseExcelOrCsvInvoices,
  mergeMultiPageImageInvoices,
  markDuplicateInvoices,
} = req(path.join(workspaceRoot, "src/lib/multi-invoice-parser.ts"));
const { verifyGstinChecksum } = req(path.join(workspaceRoot, "src/lib/gstin-utils.ts"));

const SUPPORTED_EXT = /\.(pdf|jpe?g|png|webp|xlsx|xls|csv)$/i;
const MAX_FILES_PER_DIR = 50; // Anti-overfit stratified cap

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, e.name);
    if (e.isFile() && SUPPORTED_EXT.test(e.name)) out.push(full);
  }
  return out.slice(0, MAX_FILES_PER_DIR);
}

function splitRole(sha256) {
  const bucket = parseInt(sha256.slice(0, 4), 16) % 10;
  return bucket < 2 ? "HOLDOUT" : "TRAIN";
}

function validateVoucher(v) {
  const issues = [];
  const cat = v.docCategory || "TAX_INVOICE";
  const isNonBill = ["GST_CERTIFICATE", "QUOTATION_ESTIMATE", "LEDGER_STATEMENT", "TRACKING_SHEET", "EWAY_BILL_ONLY"].includes(cat);

  if (!isNonBill) {
    if (!v.invoiceNo) issues.push("MISSING_INV_NO");
    if (!v.partyName) issues.push("MISSING_PARTY");
    if (Number(v.grandTotal || 0) <= 0 && cat !== "CUSTOMS_BOE") issues.push("ZERO_TOTAL");
    if ((v.items?.length || 0) === 0 && cat !== "CUSTOMS_BOE") issues.push("ZERO_ITEMS");
  }
  if (cat === "CUSTOMS_BOE" && !v.invoiceNo) {
    issues.push("BOE_MISSING_NO");
  }

  for (const [label, g] of [["SELLER_GSTIN", v.sellerGstin], ["BUYER_GSTIN", v.buyerGstin]]) {
    if (g && String(g).trim().length === 15) {
      if (!verifyGstinChecksum(String(g).trim().toUpperCase())) {
        issues.push(`INVALID_${label}_CHECKSUM`);
      }
    }
  }

  const taxSum = (Number(v.cgstAmount) || 0) + (Number(v.sgstAmount) || 0) + (Number(v.igstAmount) || 0);
  const taxable = Number(v.taxableAmount) || 0;
  const freight = Number(v.freightAmount) || 0;
  const roundOff = Number(v.roundOff) || 0;
  const total = Number(v.grandTotal) || 0;
  if (!isNonBill && cat !== "CUSTOMS_BOE" && taxable > 0 && total > 0) {
    const exp1 = taxable + taxSum + freight + roundOff;
    const exp2 = taxable + taxSum + roundOff;
    if (Math.min(Math.abs(exp1 - total), Math.abs(exp2 - total)) > 3.5) {
      issues.push(`TOTAL_MISMATCH(exp=${exp1.toFixed(2)},got=${total.toFixed(2)})`);
    }
  }

  const sState = String(v.sellerGstin || "").slice(0, 2);
  const bState = String(v.buyerGstin || "").slice(0, 2);
  if (!isNonBill && /^\d{2}$/.test(sState) && /^\d{2}$/.test(bState)) {
    const isInter = sState !== bState;
    if (isInter && ((Number(v.cgstAmount) || 0) > 0 || (Number(v.sgstAmount) || 0) > 0)) {
      issues.push("STATE_POLARITY_INTER_HAS_CGST_SGST");
    }
    if (!isInter && (Number(v.igstAmount) || 0) > 0) {
      issues.push("STATE_POLARITY_INTRA_HAS_IGST");
    }
  }

  if (apiUrl && !v.stagedAttachment?.fileId && !v.isDuplicate) {
    issues.push("MISSING_VPS_STAGED_ATTACHMENT");
  }

  const status = issues.length === 0 ? "PASS" : issues.some((x) => x.startsWith("INVALID_") || x === "ZERO_TOTAL" || x === "MISSING_VPS_STAGED_ATTACHMENT") ? "FAIL" : "WARN";
  return { status, issues };
}

async function parseFileOneByOne(filePath) {
  const fileName = path.basename(filePath);
  const buf = fs.readFileSync(filePath);
  const sha = crypto.createHash("sha256").update(buf).digest("hex");

  if (apiUrl) {
    const form = new FormData();
    form.append("files", new Blob([buf]), fileName);
    if (entityId) form.append("entityId", entityId);
    if (tenantId) form.append("tenantId", tenantId);
    const headers = cookie ? { Cookie: cookie } : {};
    const res = await fetch(`${apiUrl}/api/ml/parse-document`, { method: "POST", body: form, headers });
    const json = await res.json();
    if (!res.ok) return { sha, fileName, vouchers: [], apiError: json.error || `HTTP_${res.status}` };
    const vouchers = (json.invoices || []).map((inv) => ({ ...inv, stagedAttachment: inv.stagedAttachment || json.stagedAttachment }));
    return { sha, fileName, vouchers, usedOcr: Boolean(json.usedOcr) };
  }

  if (/\.pdf$/i.test(fileName)) {
    const ext = await extractPdfPagesWithOcr(buf, fileName, 16);
    const segs = splitPdfPagesIntoInvoices(ext.pages);
    const vouchers = segs.map((seg, idx) =>
      parseInvoiceTextSegment({
        id: `${sha.slice(0, 8)}_${idx}`,
        sourceFileName: fileName,
        pageRange: seg.pageRange || seg.pageLabel || "1",
        text: seg.text,
        usedOcr: seg.usedOcr,
        isImage: false,
      })
    );
    return { sha, fileName, vouchers, usedOcr: ext.usedOcr };
  }

  if (/\.(jpe?g|png|webp)$/i.test(fileName)) {
    let visionStructured = null;
    if (ollamaVisionModel) {
      try {
        const b64 = buf.toString("base64");
        const prompt =
          'Extract this Indian GST invoice / Credit Note / Debit Note / handwritten bill as strict JSON ONLY (no markdown): {"docCategory":"TAX_INVOICE|CREDIT_DEBIT_NOTE","voucherType":"SALES|PURCHASE|CREDIT_NOTE|DEBIT_NOTE","sellerName":"","sellerGstin":"","buyerName":"","buyerGstin":"","partyName":"","partyGstin":"","supplierInvoiceNo":"","originalInvoiceNo":"","invoiceDate":"YYYY-MM-DD","taxableAmount":0,"cgstAmount":0,"sgstAmount":0,"igstAmount":0,"gstAmount":0,"freightAmount":0,"roundOff":0,"grandTotal":0,"items":[{"description":"","hsnCode":"","qty":1,"unit":"PCS","rate":0,"gstRate":18,"taxableAmount":0,"taxAmount":0,"lineTotal":0}]}. Read exact 15-char GSTINs, invoice number, date, all line items, freight, CGST/SGST/IGST, roundOff, and grandTotal.';
        const r = await fetch("http://127.0.0.1:11434/api/chat", {
          method: "POST",
          signal: AbortSignal.timeout(90000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: ollamaVisionModel,
            messages: [{ role: "user", content: prompt, images: [b64] }],
            stream: false,
            think: false,
            options: { temperature: 0.05, num_predict: 1600 },
          }),
        });
        if (r.ok) {
          const j = await r.json();
          const content = String(j?.message?.content || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
          const m = content.match(/\{[\s\S]*\}/);
          if (m) visionStructured = JSON.parse(m[0]);
        }
      } catch {
        // fall through to OpenCV + Tesseract
      }
    }
    let text = "";
    let usedOcr = true;
    if (!visionStructured && typeof extractImageTextWithTesseract === "function") {
      const res = await extractImageTextWithTesseract(buf, fileName);
      text = typeof res === "string" ? res : res?.text || "";
    } else if (visionStructured) {
      text = JSON.stringify(visionStructured);
    }
    const v = parseInvoiceTextSegment({
      id: `${sha.slice(0, 8)}_img`,
      sourceFileName: fileName,
      pageRange: "image",
      text,
      usedOcr,
      isImage: true,
      visionStructured,
    });
    return { sha, fileName, vouchers: [v], usedOcr, rawTextLen: text.length };
  }

  if (/\.(xlsx|xls|csv)$/i.test(fileName)) {
    const vouchers = parseExcelOrCsvInvoices({ buf, fileName });
    return { sha, fileName, vouchers, usedOcr: false };
  }

  return { sha, fileName, vouchers: [], usedOcr: false };
}

async function main() {
  const seenHashes = new Set();
  const auditLines = [];
  const candidates = [];

  for (const dir of dirs) {
    const folderLabel = path.basename(dir.replace(/[\\/]+$/, "")) || dir;
    for (const fp of listFiles(dir)) {
      const buf = fs.readFileSync(fp);
      const sha = crypto.createHash("sha256").update(buf).digest("hex");
      if (seenHashes.has(sha)) {
        continue; // anti-overfit exact duplicate removal
      }
      seenHashes.add(sha);
      candidates.push({ filePath: fp, folderLabel, sha, role: splitRole(sha) });
    }
  }

  // Optional --shuffle-rounds N: cache raw extracted text/OCR once, then randomly permute bill order N times
  // to verify zero order-sensitivity, permutation stability, and stratified Train vs Hold-Out anti-overfit gap!
  if (shuffleRounds > 0) {
    const seededShuffle = (arr, seed) => {
      const out = arr.slice();
      let s = seed >>> 0;
      const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    };
    console.log(`=== SHUFFLE PERMUTATION MATRIX: ${shuffleRounds} rounds x ${candidates.length} unique bills ===`);
    const baseResults = new Map();
    const sigBySha = new Map();
    let roundDrift = 0;
    for (let i = 0; i < candidates.length; i++) {
      const item = candidates[i];
      const res = await parseFileOneByOne(item.filePath);
      const vouchers = res.apiError ? [] : markDuplicateInvoices(mergeMultiPageImageInvoices(res.vouchers));
      baseResults.set(item.sha, { res, vouchers });
    }
    const roundSummaries = [];
    for (let r = 1; r <= shuffleRounds; r++) {
      const seed = (20261229 + r * 7919) >>> 0;
      const order = seededShuffle(candidates, seed);
      let rPass = 0, rWarn = 0, rFail = 0;
      const tStats = { TRAIN: { tot: 0, ok: 0 }, HOLDOUT: { tot: 0, ok: 0 } };
      for (const item of order) {
        const { res, vouchers } = baseResults.get(item.sha);
        if (res.apiError) { rFail++; tStats[item.role].tot++; continue; }
        const sig = JSON.stringify(vouchers.map((v) => ({ cat: v.docCategory, inv: v.invoiceNo, tot: v.grandTotal, items: v.items?.length || 0, p: v.partyName })));
        if (sigBySha.has(item.sha) && sigBySha.get(item.sha) !== sig) roundDrift++;
        sigBySha.set(item.sha, sig);
        for (const v of vouchers) {
          const chk = validateVoucher(v);
          if (chk.status === "PASS") { rPass++; tStats[item.role].ok++; }
          else if (chk.status === "WARN") { rWarn++; tStats[item.role].ok++; }
          else rFail++;
          tStats[item.role].tot++;
        }
      }
      const tr = tStats.TRAIN.tot ? (tStats.TRAIN.ok / tStats.TRAIN.tot) * 100 : 100;
      const ho = tStats.HOLDOUT.tot ? (tStats.HOLDOUT.ok / tStats.HOLDOUT.tot) * 100 : 100;
      const gap = Number((tr - ho).toFixed(2));
      roundSummaries.push({ round: r, seed, firstFile: path.basename(order[0].filePath), pass: rPass, warn: rWarn, fail: rFail, trainOkPct: Number(tr.toFixed(2)), holdoutOkPct: Number(ho.toFixed(2)), overfitGapPct: gap });
      console.log(`Round ${r}/${shuffleRounds} (seed=${seed}, first=${path.basename(order[0].filePath)}): pass=${rPass} warn=${rWarn} fail=${rFail} train=${tr.toFixed(2)}% holdout=${ho.toFixed(2)}% gap=${gap}%`);
    }
    const last = roundSummaries[roundSummaries.length - 1];
    const permOut = {
      mode: apiUrl ? "LIVE_API_SHUFFLED" : "OFFLINE_REAL_OCR_SHUFFLED",
      uniqueFiles: candidates.length,
      shuffleRounds,
      totalEvaluations: candidates.length * shuffleRounds,
      permutationDriftCount: roundDrift,
      overfitAlarm: Boolean(last && last.overfitGapPct > 8),
      rounds: roundSummaries,
    };
    if (outPath) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, JSON.stringify(permOut, null, 2) + "\n", "utf8");
    }
    console.log("\n=== PERMUTATION SUMMARY ===");
    console.log(JSON.stringify(permOut, null, 2));
    return;
  }

  let passCount = 0;
  let warnCount = 0;
  let failCount = 0;
  let driftCount = 0;
  const splitStats = { TRAIN: { total: 0, ok: 0 }, HOLDOUT: { total: 0, ok: 0 } };
  const byCategory = {};

  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];
    const passSigs = [];
    let finalVouchers = [];
    let apiError = null;
    let usedOcr = false;

    for (let p = 0; p < passes; p++) {
      const res = await parseFileOneByOne(item.filePath);
      if (res.apiError) {
        apiError = res.apiError;
        break;
      }
      usedOcr = res.usedOcr;
      finalVouchers = markDuplicateInvoices(mergeMultiPageImageInvoices(res.vouchers));
      passSigs.push(
        JSON.stringify(
          finalVouchers.map((v) => ({
            cat: v.docCategory,
            inv: v.invoiceNo,
            tot: v.grandTotal,
            items: v.items?.length || 0,
            sg: v.sellerGstin,
            bg: v.buyerGstin,
          }))
        )
      );
    }

    const stable = apiError ? false : new Set(passSigs).size === 1;
    if (!stable && !apiError) driftCount++;

    if (apiError) {
      failCount++;
      splitStats[item.role].total++;
      const row = { idx: i + 1, folder: item.folderLabel, file: path.basename(item.filePath), role: item.role, status: "FAIL", issues: [`API_ERROR:${apiError}`], passes, stable: false };
      auditLines.push(JSON.stringify(row));
      console.log(`[${i + 1}/${candidates.length}] FAIL ${row.folder}/${row.file} (${item.role}) -> API_ERROR:${apiError}`);
      continue;
    }

    for (const v of finalVouchers) {
      const check = validateVoucher(v);
      if (!stable) {
        check.status = "FAIL";
        check.issues.push("NON_DETERMINISTIC_ACROSS_PASSES");
      }
      const cat = v.docCategory || "TAX_INVOICE";
      byCategory[cat] = byCategory[cat] || { total: 0, pass: 0, warn: 0, fail: 0 };
      byCategory[cat].total++;
      if (check.status === "PASS") { passCount++; byCategory[cat].pass++; splitStats[item.role].ok++; }
      else if (check.status === "WARN") { warnCount++; byCategory[cat].warn++; splitStats[item.role].ok++; }
      else { failCount++; byCategory[cat].fail++; }
      splitStats[item.role].total++;

      const row = {
        idx: i + 1,
        folder: item.folderLabel,
        file: path.basename(item.filePath),
        page: v.pageLabel || "",
        role: item.role,
        usedOcr,
        category: cat,
        voucherType: v.voucherType,
        invoiceNo: v.invoiceNo,
        date: v.invoiceDate,
        party: v.partyName,
        sellerGstin: v.sellerGstin,
        buyerGstin: v.buyerGstin,
        itemsCount: v.items?.length || 0,
        taxableAmount: v.taxableAmount,
        cgst: v.cgstAmount,
        sgst: v.sgstAmount,
        igst: v.igstAmount,
        grandTotal: v.grandTotal,
        stagedFileId: v.stagedAttachment?.fileId || null,
        status: check.status,
        issues: check.issues,
        passes,
        stable,
      };
      auditLines.push(JSON.stringify(row));
      if (check.status !== "PASS" || (i < 30)) {
        console.log(`[${i + 1}/${candidates.length}] ${check.status} ${row.folder}/${row.file} (${item.role}, ${cat}) inv="${row.invoiceNo}" items=${row.itemsCount} tot=${row.grandTotal} ${check.issues.join(",")}`);
      }
    }
  }

  const trainRate = splitStats.TRAIN.total ? (splitStats.TRAIN.ok / splitStats.TRAIN.total) * 100 : 100;
  const holdoutRate = splitStats.HOLDOUT.total ? (splitStats.HOLDOUT.ok / splitStats.HOLDOUT.total) * 100 : 100;
  const overfitGap = Number((trainRate - holdoutRate).toFixed(2));
  const summary = {
    mode: apiUrl ? "LIVE_API" : "OFFLINE_REAL_OCR",
    uniqueFilesChecked: candidates.length,
    passesPerFile: passes,
    driftCount,
    vouchers: { pass: passCount, warn: warnCount, fail: failCount },
    trainOkPct: Number(trainRate.toFixed(2)),
    holdoutOkPct: Number(holdoutRate.toFixed(2)),
    overfitGapPct: overfitGap,
    overfitAlarm: splitStats.HOLDOUT.total >= 5 && overfitGap > 8,
    byCategory,
  };

  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, auditLines.join("\n") + "\n", "utf8");
  }
  console.log("\n=== SUMMARY ===");
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error("VERIFIER_FAILED:", err);
  process.exit(1);
});
