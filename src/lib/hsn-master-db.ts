import { eq, sql } from "drizzle-orm";
import { db, mlModelRegistry } from "@/db";
import { extractCleanHsCode, lookupHsnByCode } from "@/lib/hsn-catalog";
import {
  evaluateConditionalHsnGstRule,
  type ConditionalGstEvaluation,
} from "@/lib/hsn-conditional-rules";

export interface HsnRateHistoryEntry {
  effectiveFrom: string;
  gstRate: number;
  cessRate?: number;
  notificationNo: string;
  source: string;
  note?: string;
}

export interface HsnMasterLookupResult {
  found: boolean;
  code: string;
  matchedCode: string;
  type: "HSN" | "SAC";
  description: string;
  gstRate: number;
  currentGstRate: number;
  effectiveFrom: string;
  notificationNo: string;
  rateSource: string;
  rateHistory: HsnRateHistoryEntry[];
  asOfDate: string;
  section?: string;
  heading?: string;
  itemMatchPct: number;
  itemMatchStatus: "MATCH" | "REVIEW" | "MISMATCH" | "NA";
  matchedKeywords: string[];
  sourceBackend: "POSTGRES_JSONB" | "CURATED_FALLBACK" | "NOT_FOUND";
  conditionalRule?: ConditionalGstEvaluation;
}

const HSN_STOPWORDS = new Set([
  "of",
  "the",
  "and",
  "or",
  "for",
  "other",
  "others",
  "kind",
  "used",
  "with",
  "in",
  "to",
  "not",
  "elsewhere",
  "specified",
  "included",
  "whether",
  "similar",
  "articles",
  "article",
  "parts",
  "part",
  "thereof",
  "therein",
  "heading",
  "sub",
  "from",
  "made",
  "all",
  "by",
  "on",
  "an",
  "a",
  "as",
  "at",
  "into",
  "than",
  "such",
  "their",
  "its",
  "having",
  "being",
  "containing",
  "exceeding",
  "weight",
  "more",
  "less",
  "per",
  "nos",
  "pcs",
  "kgs",
  "kg",
  "mtr",
  "mm",
  "cm",
  "inch",
  "ft",
  "no",
  "size",
  "grade",
  "type",
]);

const TRADE_SYNONYMS: Record<string, string[]> = {
  gi: ["galvanised", "galvanized", "iron", "steel"],
  gp: ["galvanised", "galvanized", "plain", "steel", "sheet", "sheets"],
  ms: ["iron", "steel", "mild"],
  ss: ["stainless", "steel"],
  hr: ["hot", "rolled", "steel"],
  cr: ["cold", "rolled", "steel"],
  crc: ["cold", "rolled", "steel"],
  tmt: ["bars", "rods", "iron", "steel"],
  rebar: ["bars", "rods", "iron", "steel"],
  pipe: ["pipes", "tubes", "tube", "hollow", "profiles"],
  pipes: ["pipe", "tubes", "tube", "hollow", "profiles"],
  tube: ["tubes", "pipes", "pipe", "hollow"],
  tubes: ["tube", "pipes", "pipe", "hollow"],
  purlin: ["profiles", "shapes", "sections", "steel", "iron"],
  angle: ["angles", "shapes", "sections", "steel"],
  channel: ["shapes", "sections", "steel", "hollow"],
  sheet: ["sheets", "flat", "rolled", "plate"],
  sheets: ["sheet", "flat", "rolled", "plate"],
  coil: ["coils", "flat", "rolled", "strip"],
  roofing: ["sheets", "corrugated", "flat", "rolled", "structures", "steel"],
  cement: ["portland", "hydraulic", "aluminous"],
  laptop: ["automatic", "data", "processing", "machines", "computer"],
  pc: ["automatic", "data", "processing", "machines", "computer"],
  computer: ["automatic", "data", "processing", "machines"],
  ac: ["air", "conditioning", "machines"],
  tv: ["television", "receivers", "monitors"],
  fridge: ["refrigerators", "freezers"],
  car: ["motor", "vehicles", "transport", "persons"],
  freight: ["transport", "goods", "road", "services"],
  cartage: ["transport", "goods", "road", "services"],
  transport: ["freight", "goods", "passengers", "services"],
  rent: ["rental", "leasing", "immovable", "property"],
  consult: ["consulting", "consultancy", "advisory", "professional"],
  consulting: ["management", "business", "technical", "professional"],
  software: ["information", "technology", "design", "development"],
  it: ["information", "technology", "data", "computer"],
  medicine: ["medicaments", "pharmaceutical", "therapeutic"],
  pharma: ["medicaments", "pharmaceutical"],
  paint: ["paints", "varnishes", "pigments"],
  wire: ["wires", "cables", "insulated"],
  cable: ["cables", "wires", "insulated"],
  bolt: ["bolts", "screws", "nuts", "fasteners"],
  screw: ["screws", "bolts", "nuts", "fasteners"],
  valve: ["valves", "taps", "cocks"],
  solar: ["photovoltaic", "cells", "modules", "panels", "semiconductor"],
  polybag: ["bags", "sacks", "plastics", "packing"],
  box: ["boxes", "cartons", "cases", "packing"],
  carton: ["cartons", "boxes", "cases", "paper", "paperboard"],
};

function stemToken(t: string): string {
  let s = t.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (s.length <= 2) return s;
  s = s.replace(/ized$/, "ised").replace(/izing$/, "ising");
  if (s.endsWith("ies") && s.length > 4) return s.slice(0, -3) + "y";
  if (s.endsWith("es") && s.length > 4) return s.slice(0, -2);
  if (s.endsWith("s") && s.length > 3 && !s.endsWith("ss")) return s.slice(0, -1);
  return s;
}

function tokenizeMeaningful(text: string): string[] {
  const raw = String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !/^\d+$/.test(t) && !HSN_STOPWORDS.has(t));
  return Array.from(new Set(raw));
}

export function computeItemHsnMatchPct(
  itemName: string,
  hsnDescription: string
): { pct: number; status: "MATCH" | "REVIEW" | "MISMATCH" | "NA"; matchedKeywords: string[] } {
  const itemTokens = tokenizeMeaningful(itemName);
  const descTokens = tokenizeMeaningful(hsnDescription);
  if (itemTokens.length === 0 || descTokens.length === 0) {
    return { pct: 0, status: "NA", matchedKeywords: [] };
  }

  const descStems = new Set(descTokens.map(stemToken));
  const descJoined = ` ${descTokens.join(" ")} `;
  const matched: string[] = [];
  let weightedHits = 0;

  for (const tok of itemTokens) {
    const st = stemToken(tok);
    if (descStems.has(st)) {
      weightedHits += 1;
      matched.push(tok);
      continue;
    }
    if (st.length >= 4 && descTokens.some((d) => d.startsWith(st.slice(0, 4)) || st.startsWith(stemToken(d).slice(0, 4)))) {
      weightedHits += 0.72;
      matched.push(tok);
      continue;
    }
    const syns = TRADE_SYNONYMS[tok] || TRADE_SYNONYMS[st] || [];
    if (syns.some((syn) => descStems.has(stemToken(syn)) || descJoined.includes(` ${syn} `))) {
      weightedHits += 0.85;
      matched.push(`${tok}≈`);
      continue;
    }
  }

  const recall = weightedHits / itemTokens.length;
  // Soft bonus for longer matching prefix / exact multi-token hits
  const hitBonus = matched.length >= 2 ? 0.14 : matched.length === 1 ? 0.06 : 0;
  // Small penalty if item has many unrelated tokens
  const pct = Math.max(0, Math.min(100, Math.round((recall * 0.86 + hitBonus) * 100)));
  const status: "MATCH" | "REVIEW" | "MISMATCH" =
    pct >= 70 ? "MATCH" : pct >= 38 ? "REVIEW" : "MISMATCH";
  return { pct, status, matchedKeywords: matched.slice(0, 6) };
}

const GST20_EFFECTIVE_DATE = "2025-09-22";
const GST20_RARE_40_PREFIX_RE = /^(2202|2401|2402|2403|2404|21069020|8903|9302|9614|8802)/;

function applyGst20SafetyNet(
  entry: { gstRate: number; effectiveFrom: string; notificationNo: string; source: string },
  asOfDate: string,
  code?: string
): { gstRate: number; effectiveFrom: string; notificationNo: string; source: string } {
  const target = asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ? asOfDate : GST20_EFFECTIVE_DATE;
  if (target < GST20_EFFECTIVE_DATE || entry.effectiveFrom >= GST20_EFFECTIVE_DATE) return entry;
  const cleanCode = extractCleanHsCode(code || "");
  if (Math.abs(entry.gstRate - 28) < 0.01) {
    const nextRate = GST20_RARE_40_PREFIX_RE.test(cleanCode) ? 40 : 18;
    return {
      gstRate: nextRate,
      effectiveFrom: GST20_EFFECTIVE_DATE,
      notificationNo:
        nextRate === 40
          ? "GST 2.0 Notif. 09/2025-CT(Rate) w.e.f. 2025-09-22 (Rare 40% demerit slab)"
          : "GST 2.0 Notif. 09/2025-CT(Rate) w.e.f. 2025-09-22 (28% abolished -> 18%)",
      source: "GST20_STATUTORY_MAP",
    };
  }
  if (Math.abs(entry.gstRate - 12) < 0.01) {
    return {
      gstRate: 5,
      effectiveFrom: GST20_EFFECTIVE_DATE,
      notificationNo: "GST 2.0 Notif. 09/2025-CT(Rate) w.e.f. 2025-09-22 (12% abolished -> 5% merit)",
      source: "GST20_STATUTORY_MAP",
    };
  }
  return entry;
}

export function resolveHsnRateAsOfDate(
  rateHistory: HsnRateHistoryEntry[],
  asOfDate?: string | null,
  fallbackRate = 18,
  fallbackFrom = "2017-07-01",
  fallbackNotif = "",
  hsnCode?: string
): { gstRate: number; effectiveFrom: string; notificationNo: string; source: string } {
  const sorted = [...(rateHistory || [])]
    .filter((e) => e && Number.isFinite(Number(e.gstRate)) && Boolean(e.effectiveFrom))
    .sort((a, b) => String(a.effectiveFrom).localeCompare(String(b.effectiveFrom)));
  const todayIst = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  if (sorted.length === 0) {
    return applyGst20SafetyNet(
      {
        gstRate: Number(fallbackRate) || 0,
        effectiveFrom: fallbackFrom,
        notificationNo: fallbackNotif,
        source: "BASELINE",
      },
      asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ? asOfDate : todayIst,
      hsnCode
    );
  }
  const target = asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ? asOfDate : todayIst;
  let chosen = sorted[0];
  for (const entry of sorted) {
    if (entry.effectiveFrom <= target) {
      chosen = entry;
    } else {
      break;
    }
  }
  return applyGst20SafetyNet(
    {
      gstRate: Number(chosen.gstRate),
      effectiveFrom: chosen.effectiveFrom,
      notificationNo: chosen.notificationNo || "",
      source: chosen.source || "",
    },
    target,
    hsnCode
  );
}

let tableReady = false;
export async function ensureHsnMasterTable(): Promise<void> {
  if (tableReady) return;
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS hsn_master_jsonb (
        code TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        description TEXT NOT NULL,
        prefix4 TEXT NOT NULL,
        prefix2 TEXT NOT NULL,
        current_gst_rate NUMERIC(5,2) NOT NULL DEFAULT 18.00,
        effective_from TEXT NOT NULL,
        notification_no TEXT NOT NULL,
        rate_source TEXT NOT NULL,
        rate_history JSONB NOT NULL DEFAULT '[]'::jsonb,
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    tableReady = true;
  } catch {
    // Non-fatal: app falls back to curated HSN catalog if table missing/unreadable
  }
}

export async function lookupHsnMasterFromDb(
  rawCode: string,
  itemName?: string,
  asOfDate?: string | null,
  ctx?: { unitPriceInr?: number | null; qty?: number | null; unitCode?: string | null }
): Promise<HsnMasterLookupResult> {
  const digits = extractCleanHsCode(rawCode);
  const safeAsOf =
    asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate)
      ? asOfDate
      : new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const conditionalRule = evaluateConditionalHsnGstRule({
    hsnCode: digits,
    asOfDate: safeAsOf,
    unitPriceInr: ctx?.unitPriceInr,
    qty: ctx?.qty,
    unitCode: ctx?.unitCode,
  });

  if (digits.length < 2) {
    return {
      found: false,
      code: digits,
      matchedCode: "",
      type: "HSN",
      description: "",
      gstRate: 0,
      currentGstRate: 0,
      effectiveFrom: "",
      notificationNo: "",
      rateSource: "",
      rateHistory: [],
      asOfDate: safeAsOf,
      itemMatchPct: 0,
      itemMatchStatus: "NA",
      matchedKeywords: [],
      sourceBackend: "NOT_FOUND",
    };
  }

  await ensureHsnMasterTable();
  const candidates = Array.from(
    new Set([digits, digits.slice(0, 6), digits.slice(0, 4), digits.slice(0, 2)].filter((c) => c.length >= 2))
  );

  try {
    const res = await db.execute(sql`
      SELECT code, type, description, current_gst_rate, effective_from, notification_no, rate_source, rate_history, payload
      FROM hsn_master_jsonb
      WHERE code IN (${sql.join(candidates.map((c) => sql`${c}`), sql`, `)})
      ORDER BY length(code) DESC
      LIMIT 1
    `);
    const row = (res.rows?.[0] ?? null) as
      | {
          code: string;
          type: "HSN" | "SAC";
          description: string;
          current_gst_rate: string | number;
          effective_from: string;
          notification_no: string;
          rate_source: string;
          rate_history: HsnRateHistoryEntry[] | string;
          payload: Record<string, unknown> | string;
        }
      | null;

    if (row) {
      const history: HsnRateHistoryEntry[] = Array.isArray(row.rate_history)
        ? row.rate_history
        : (() => {
            try {
              const p = JSON.parse(String(row.rate_history || "[]"));
              return Array.isArray(p) ? p : [];
            } catch {
              return [];
            }
          })();
      const payload =
        row.payload && typeof row.payload === "object"
          ? row.payload
          : (() => {
              try {
                return JSON.parse(String(row.payload || "{}")) as Record<string, unknown>;
              } catch {
                return {};
              }
            })();
      const eff = resolveHsnRateAsOfDate(
        history,
        safeAsOf,
        Number(row.current_gst_rate || 0),
        row.effective_from || "2017-07-01",
        row.notification_no || "",
        row.code
      );
      const match = itemName?.trim()
        ? computeItemHsnMatchPct(itemName, row.description)
        : { pct: 0, status: "NA" as const, matchedKeywords: [] };
      return {
        found: true,
        code: digits,
        matchedCode: row.code,
        type: row.type === "SAC" || digits.startsWith("99") ? "SAC" : "HSN",
        description: row.description,
        gstRate:
          conditionalRule.hasConditionalRule && conditionalRule.gstRateOverride !== undefined
            ? conditionalRule.gstRateOverride
            : eff.gstRate,
        currentGstRate: Number(row.current_gst_rate || eff.gstRate),
        effectiveFrom: eff.effectiveFrom,
        notificationNo:
          conditionalRule.hasConditionalRule && conditionalRule.notificationNo
            ? conditionalRule.notificationNo
            : eff.notificationNo || row.notification_no,
        rateSource: eff.source || row.rate_source,
        rateHistory: history,
        asOfDate: safeAsOf,
        section: typeof payload.section === "string" ? payload.section : undefined,
        heading: typeof payload.heading === "string" ? payload.heading : undefined,
        itemMatchPct: match.pct,
        itemMatchStatus: match.status,
        matchedKeywords: match.matchedKeywords,
        sourceBackend: "POSTGRES_JSONB",
        conditionalRule: conditionalRule.hasConditionalRule ? conditionalRule : undefined,
      };
    }
  } catch {
    // Fall through to curated catalog
  }

  const fallback = lookupHsnByCode(digits);
  if (fallback) {
    const effFb = applyGst20SafetyNet(
      {
        gstRate: fallback.gstRate,
        effectiveFrom: "2017-07-01",
        notificationNo: "Curated HSN catalog fallback",
        source: "CURATED_CATALOG",
      },
      safeAsOf,
      fallback.hsn
    );
    const match = itemName?.trim()
      ? computeItemHsnMatchPct(itemName, fallback.description)
      : { pct: 0, status: "NA" as const, matchedKeywords: [] };
    return {
      found: true,
      code: digits,
      matchedCode: fallback.hsn,
      type: fallback.type === "SERVICES" ? "SAC" : "HSN",
      description: fallback.description,
      gstRate: effFb.gstRate,
      currentGstRate: effFb.gstRate,
      effectiveFrom: effFb.effectiveFrom,
      notificationNo: effFb.notificationNo,
      rateSource: effFb.source,
      rateHistory: [
        {
          effectiveFrom: effFb.effectiveFrom,
          gstRate: effFb.gstRate,
          notificationNo: effFb.notificationNo,
          source: effFb.source,
        },
      ],
      asOfDate: safeAsOf,
      itemMatchPct: match.pct,
      itemMatchStatus: match.status,
      matchedKeywords: match.matchedKeywords,
      sourceBackend: "CURATED_FALLBACK",
    };
  }

  return {
    found: false,
    code: digits,
    matchedCode: "",
    type: digits.startsWith("99") ? "SAC" : "HSN",
    description: "",
    gstRate: 0,
    currentGstRate: 0,
    effectiveFrom: "",
    notificationNo: "",
    rateSource: "",
    rateHistory: [],
    asOfDate: safeAsOf,
    itemMatchPct: 0,
    itemMatchStatus: "NA",
    matchedKeywords: [],
    sourceBackend: "NOT_FOUND",
  };
}

export async function getHsnDirectoryManifest(): Promise<Record<string, unknown> | null> {
  try {
    const [row] = await db
      .select({ jsonb: mlModelRegistry.parameters_jsonb })
      .from(mlModelRegistry)
      .where(eq(mlModelRegistry.model_key, "global_hsn_master_directory_jsonb"))
      .limit(1);
    return row?.jsonb ?? null;
  } catch {
    return null;
  }
}

export async function appendAdminHsnNotification(params: {
  code: string;
  effectiveFrom: string;
  gstRate: number;
  cessRate?: number;
  notificationNo: string;
  description?: string;
  note?: string;
}): Promise<{ ok: true; record: HsnMasterLookupResult } | { ok: false; error: string }> {
  const code = extractCleanHsCode(params.code);
  if (code.length < 2) return { ok: false, error: "Valid 2-8 digit HSN/SAC code required." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.effectiveFrom)) {
    return { ok: false, error: "effectiveFrom must be YYYY-MM-DD." };
  }
  const gstRate = Number(params.gstRate);
  if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 40) {
    return { ok: false, error: "GST rate must be between 0% and 40%." };
  }

  await ensureHsnMasterTable();
  const ctype = code.startsWith("99") ? "SAC" : "HSN";
  const newEntry: HsnRateHistoryEntry = {
    effectiveFrom: params.effectiveFrom,
    gstRate: Number(gstRate.toFixed(2)),
    cessRate: Number((params.cessRate || 0).toFixed(2)),
    notificationNo: params.notificationNo.trim(),
    source: "ADMIN_NOTIFICATION",
    note: params.note?.trim() || "Recorded via Master Admin CBIC Notification update",
  };

  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`hsn_master:${code}`}))`);
    const existingRes = await tx.execute(sql`
      SELECT description, rate_history, payload FROM hsn_master_jsonb WHERE code = ${code} LIMIT 1
    `);
    const existing = (existingRes.rows?.[0] ?? null) as
      | { description?: string; rate_history?: HsnRateHistoryEntry[] | string; payload?: Record<string, unknown> }
      | null;

    let hist: HsnRateHistoryEntry[] = [];
    if (existing?.rate_history) {
      hist = Array.isArray(existing.rate_history)
        ? [...existing.rate_history]
        : (JSON.parse(String(existing.rate_history || "[]")) as HsnRateHistoryEntry[]);
    }
    // Append-only by notification+effectiveFrom (preserve every historical date!)
    const dupIdx = hist.findIndex(
      (h) => h.effectiveFrom === newEntry.effectiveFrom && h.source === "ADMIN_NOTIFICATION"
    );
    if (dupIdx >= 0) {
      hist[dupIdx] = newEntry;
    } else {
      hist.push(newEntry);
    }
    hist.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
    const latest = hist[hist.length - 1];
    const finalDesc = params.description?.trim() || existing?.description || `${ctype} ${code}`;
    const payload = {
      ...(existing?.payload && typeof existing.payload === "object" ? existing.payload : {}),
      updatedAt: new Date().toISOString(),
    };

    await tx.execute(sql`
      INSERT INTO hsn_master_jsonb
        (code, type, description, prefix4, prefix2, current_gst_rate, effective_from, notification_no, rate_source, rate_history, payload, updated_at)
      VALUES
        (${code}, ${ctype}, ${finalDesc}, ${code.slice(0, 4)}, ${code.slice(0, 2)}, ${latest.gstRate}, ${latest.effectiveFrom}, ${latest.notificationNo}, ${latest.source}, ${JSON.stringify(hist)}::jsonb, ${JSON.stringify(payload)}::jsonb, NOW())
      ON CONFLICT (code) DO UPDATE SET
        description = EXCLUDED.description,
        current_gst_rate = EXCLUDED.current_gst_rate,
        effective_from = EXCLUDED.effective_from,
        notification_no = EXCLUDED.notification_no,
        rate_source = EXCLUDED.rate_source,
        rate_history = EXCLUDED.rate_history,
        payload = EXCLUDED.payload,
        updated_at = NOW()
    `);
  });

  const record = await lookupHsnMasterFromDb(code, undefined, params.effectiveFrom);
  return { ok: true, record };
}
