import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ImportArchiveDocument } from "@/lib/import-archive";

export interface StructuredTensorRecord {
  aspect: "HEADER_META" | "BOE_CUSTOMS_DUTIES" | "LOGISTICS_PACKING" | "ITEMS_MATRIX";
  shape: number[];
  dtype: "float32";
  framework: string;
  values: number[][];
}

export interface TensorBundleResult {
  framework: string;
  tensors: StructuredTensorRecord[];
}

function hashTokensToVec(text: string, dims: number): number[] {
  const vec = new Array<number>(dims).fill(0);
  const tokens = (text || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
  const feats = [...tokens];
  for (let i = 0; i < tokens.length - 1; i++) {
    feats.push(`${tokens[i]}_${tokens[i + 1]}`);
  }
  for (const tok of feats) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % dims;
    const sign = (h & 1) === 0 ? 1 : -1;
    vec[idx] += sign;
  }
  return vec;
}

function l2Normalize(row: number[]): number[] {
  const norm = Math.sqrt(row.reduce((s, v) => s + v * v, 0));
  if (norm <= 0) return row.map(() => 0);
  return row.map((v) => Number((v / norm).toFixed(6)));
}

function encodeFallbackJs(doc: ImportArchiveDocument): TensorBundleResult {
  const company = doc.company || { name: "" };
  const boe = doc.boe || null;
  const inv = doc.invoice || null;
  const pl = doc.packingList || null;

  const headerVec = l2Normalize(
    hashTokensToVec(
      [doc.docKind, company.name, company.gstin, boe?.boeNo, boe?.boeDate, inv?.invoiceNo, inv?.invoiceDate, inv?.supplierName, inv?.currencyCode].join(" "),
      128
    )
  );
  const boeVec = l2Normalize(
    hashTokensToVec(
      [boe?.boeNo, boe?.boeDate, boe?.portCode, boe?.challanNo, boe?.totalAssessableValueInr, boe?.bcdInr, boe?.swsInr, boe?.totalIgstInr, boe?.totalGstTaxableValueInr].join(" "),
      128
    )
  );
  const logVec = l2Normalize(
    hashTokensToVec(
      [pl?.containerNo, pl?.blNo, pl?.blDate, pl?.portOfDischarge, pl?.finalDestination, pl?.cartons, pl?.grossWeightKg, inv?.countryOfOrigin, pl?.fromPincode, pl?.toPincode].join(" "),
      128
    )
  );
  const itemRows = (doc.items || []).slice(0, 200).map((it) => {
    const txtPart = hashTokensToVec(
      [it.itemName, it.rawBoeDescription, it.hsnCode, it.unit, it.altUnit, `gst_${it.gstRate}`].join(" "),
      56
    );
    const nums = [
      it.qty,
      it.txnAmountInr,
      it.boeAssessableValueInr || 0,
      it.bcdAmountInr || 0,
      it.swsAmountInr || 0,
      it.gstTaxableValueInr || 0,
      it.igstOrGstAmountInr || 0,
      it.gstRate,
    ].map((x) => Math.log1p(Math.max(0, Number(x || 0))));
    const numNorm = l2Normalize(nums);
    return l2Normalize([...txtPart, ...numNorm]);
  });

  const framework = "js-tensor-fallback";
  return {
    framework,
    tensors: [
      { aspect: "HEADER_META", shape: [1, 128], dtype: "float32", framework, values: [headerVec] },
      { aspect: "BOE_CUSTOMS_DUTIES", shape: [1, 128], dtype: "float32", framework, values: [boeVec] },
      { aspect: "LOGISTICS_PACKING", shape: [1, 128], dtype: "float32", framework, values: [logVec] },
      { aspect: "ITEMS_MATRIX", shape: [itemRows.length, 64], dtype: "float32", framework, values: itemRows },
    ],
  };
}

function resolveTfPython(): { python: string; script: string } | null {
  const script = path.join(process.cwd(), "ml", "archive_tf", "tensor_encoder.py");
  if (!fs.existsSync(script)) return null;
  const candidates = [
    process.env.TF_PYTHON_BIN || "",
    "/opt/tf-embed-venv/bin/python",
  ].filter(Boolean);
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return { python: bin, script };
  }
  return null;
}

/**
 * Generates multi-aspect structured TensorFlow tensors (`[1, 128]` header/BOE/logistics + `[N, 64]` 2D item matrix).
 * Uses `/opt/tf-embed-venv/bin/python` + `ml/archive_tf/tensor_encoder.py` when available on the VPS;
 * falls back cleanly to identical-shape JS tensors locally so dev environments stay non-blocking.
 */
export async function generateMultiTableTensors(doc: ImportArchiveDocument): Promise<TensorBundleResult> {
  const tfBin = resolveTfPython();
  if (!tfBin) return encodeFallbackJs(doc);

  return new Promise((resolve) => {
    const child = execFile(
      tfBin.python,
      [tfBin.script],
      {
        timeout: 25_000,
        maxBuffer: 12 * 1024 * 1024,
        env: { ...process.env, TF_CPP_MIN_LOG_LEVEL: "3", CUDA_VISIBLE_DEVICES: "-1" },
      },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(encodeFallbackJs(doc));
          return;
        }
        try {
          const parsed = JSON.parse(stdout) as {
            framework?: string;
            tensors?: Array<{
              aspect: StructuredTensorRecord["aspect"];
              shape: number[];
              dtype: "float32";
              values: number[][];
            }>;
          };
          if (parsed.framework && Array.isArray(parsed.tensors) && parsed.tensors.length === 4) {
            resolve({
              framework: parsed.framework,
              tensors: parsed.tensors.map((t) => ({ ...t, framework: parsed.framework! })),
            });
            return;
          }
        } catch {
          // fallback below
        }
        resolve(encodeFallbackJs(doc));
      }
    );
    child.stdin?.write(JSON.stringify(doc));
    child.stdin?.end();
  });
}

export async function generateQueryTensor(text: string, dims = 128): Promise<{ framework: string; values: number[] }> {
  const tfBin = resolveTfPython();
  if (!tfBin) {
    return { framework: "js-tensor-fallback", values: l2Normalize(hashTokensToVec(text, dims)) };
  }
  return new Promise((resolve) => {
    const child = execFile(
      tfBin.python,
      [tfBin.script],
      {
        timeout: 15_000,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, TF_CPP_MIN_LOG_LEVEL: "3", CUDA_VISIBLE_DEVICES: "-1" },
      },
      (err, stdout) => {
        if (!err && stdout) {
          try {
            const p = JSON.parse(stdout) as { framework?: string; values?: number[][] };
            if (p.framework && Array.isArray(p.values?.[0])) {
              resolve({ framework: p.framework, values: p.values[0] });
              return;
            }
          } catch {
            // fallback
          }
        }
        resolve({ framework: "js-tensor-fallback", values: l2Normalize(hashTokensToVec(text, dims)) });
      }
    );
    child.stdin?.write(JSON.stringify({ mode: "query", dims, text }));
    child.stdin?.end();
  });
}
