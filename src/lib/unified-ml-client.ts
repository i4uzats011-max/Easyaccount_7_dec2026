import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface UnifiedMlFrameworksMeta {
  tensorflow: string;
  pytorch: string;
  scikitLearn: string;
  numpy: string;
  pytorchLayoutModuleReady?: boolean;
}

export interface UnifiedMlAnomalyItem {
  sno: number;
  itemName: string;
  anomalyScore: number;
  txnAmountInr: number;
  gstTaxableValueInr: number;
}

export interface UnifiedMlTaxScore {
  section: string;
  sklearnSimilarity: number;
  pytorchProbability: number;
  tensorflowNormalizedScore: number;
}

function resolveUnifiedPython(): { python: string; script: string } | null {
  const script = path.join(process.cwd(), "ml", "unified_ml", "engine.py");
  if (!fs.existsSync(script)) return null;
  const candidates = [
    process.env.UNIFIED_ML_PYTHON_BIN || "",
    process.env.TF_PYTHON_BIN || "",
    "/opt/tf-embed-venv/bin/python",
  ].filter(Boolean);
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return { python: bin, script };
  }
  return null;
}

export async function invokeUnifiedMl<T = Record<string, unknown>>(
  request: Record<string, unknown>,
  timeoutMs = 20_000
): Promise<T | null> {
  const env = resolveUnifiedPython();
  if (!env) return null;

  return new Promise((resolve) => {
    const child = execFile(
      env.python,
      [env.script],
      {
        timeout: timeoutMs,
        maxBuffer: 12 * 1024 * 1024,
        env: {
          ...process.env,
          TF_CPP_MIN_LOG_LEVEL: "3",
          CUDA_VISIBLE_DEVICES: "-1",
        },
      },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(null);
          return;
        }
        try {
          resolve(JSON.parse(stdout) as T);
        } catch {
          resolve(null);
        }
      }
    );
    child.stdin?.write(JSON.stringify(request));
    child.stdin?.end();
  });
}

export async function getUnifiedMlHealth(): Promise<{
  ok: boolean;
  frameworks: UnifiedMlFrameworksMeta | null;
}> {
  const res = await invokeUnifiedMl<{ ok?: boolean; frameworks?: UnifiedMlFrameworksMeta }>(
    { mode: "health" },
    12_000
  );
  if (!res?.ok || !res.frameworks) return { ok: false, frameworks: null };
  return { ok: true, frameworks: res.frameworks };
}

export async function runUnifiedTaxPredict(params: {
  text: string;
  amount: number;
  candidates: Array<{
    section: string;
    corpus: string;
    ruleConfidence: number;
    aboveThreshold: boolean;
  }>;
}): Promise<{ frameworks: UnifiedMlFrameworksMeta; scores: UnifiedMlTaxScore[] } | null> {
  const res = await invokeUnifiedMl<{
    ok?: boolean;
    frameworks?: UnifiedMlFrameworksMeta;
    scores?: UnifiedMlTaxScore[];
  }>({ mode: "tax_predict", ...params }, 15_000);
  if (!res?.ok || !res.frameworks || !Array.isArray(res.scores)) return null;
  return { frameworks: res.frameworks, scores: res.scores };
}

export async function runUnifiedOrchestrateInsight(params: {
  itemOrNarration: string;
  amount: number;
  paymentMode: string;
  isInterState: boolean;
}): Promise<{
  frameworks: UnifiedMlFrameworksMeta;
  fusedRiskScore: number;
  sklearnAnomalyFlag: boolean;
  tensorflowVector: number[];
  cashSec40A3Flag: boolean;
} | null> {
  const res = await invokeUnifiedMl<{
    ok?: boolean;
    frameworks?: UnifiedMlFrameworksMeta;
    fusedRiskScore?: number;
    sklearnAnomalyFlag?: boolean;
    tensorflowVector?: number[];
    cashSec40A3Flag?: boolean;
  }>({ mode: "orchestrate", ...params }, 15_000);
  if (!res?.ok || !res.frameworks) return null;
  return {
    frameworks: res.frameworks,
    fusedRiskScore: Number(res.fusedRiskScore || 0),
    sklearnAnomalyFlag: Boolean(res.sklearnAnomalyFlag),
    tensorflowVector: Array.isArray(res.tensorflowVector) ? res.tensorflowVector : [],
    cashSec40A3Flag: Boolean(res.cashSec40A3Flag),
  };
}

export async function runUnifiedItemAnomalyScan(
  items: Array<{
    sno?: number;
    itemName?: string;
    txnAmountInr?: number;
    boeAssessableValueInr?: number;
    gstTaxableValueInr?: number;
    gstRate?: number;
  }>
): Promise<{
  frameworks: UnifiedMlFrameworksMeta;
  anomalies: UnifiedMlAnomalyItem[];
} | null> {
  if (items.length < 4) return null;
  const res = await invokeUnifiedMl<{
    ok?: boolean;
    frameworks?: UnifiedMlFrameworksMeta;
    anomalies?: UnifiedMlAnomalyItem[];
  }>({ mode: "anomaly_scan", items }, 15_000);
  if (!res?.ok || !res.frameworks) return null;
  return { frameworks: res.frameworks, anomalies: Array.isArray(res.anomalies) ? res.anomalies : [] };
}
