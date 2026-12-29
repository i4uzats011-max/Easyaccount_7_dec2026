import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";

export interface GstinStatusHistoryItem {
  gstin: string;
  taxpayerType: string;
  status: string;
  effectiveFrom: string;
  recordedAt: string;
  source: string;
}

let gstHistReady = false;
let udyamCacheReady = false;

export async function ensureGstinStatusHistoryTable(): Promise<void> {
  if (gstHistReady) return;
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS gstin_status_history (
        id BIGSERIAL PRIMARY KEY,
        gstin TEXT NOT NULL,
        taxpayer_type TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT '',
        effective_from TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'API',
        recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_gstin_status_history_gstin
      ON gstin_status_history (gstin, recorded_at DESC)
    `);
    gstHistReady = true;
  } catch {
    // Non-fatal
  }
}

export async function recordGstinStatusSnapshot(params: {
  gstin: string;
  taxpayerType?: string | null;
  status?: string | null;
  effectiveFrom?: string | null;
  source?: string;
}): Promise<void> {
  const cleanGstin = (params.gstin || "").trim().toUpperCase();
  if (!/^[0-9A-Z]{15}$/.test(cleanGstin)) return;
  const tp = String(params.taxpayerType || "").trim();
  const st = String(params.status || "").trim();
  if (!tp && !st) return;

  await ensureGstinStatusHistoryTable();
  const eff =
    params.effectiveFrom && /^\d{4}-\d{2}-\d{2}$/.test(params.effectiveFrom)
      ? params.effectiveFrom
      : new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  try {
    const last = await db.execute(sql`
      SELECT taxpayer_type, status FROM gstin_status_history
      WHERE gstin = ${cleanGstin}
      ORDER BY recorded_at DESC, id DESC
      LIMIT 1
    `);
    const prev = (last.rows?.[0] ?? null) as { taxpayer_type?: string; status?: string } | null;
    if (
      prev &&
      String(prev.taxpayer_type || "").toLowerCase() === tp.toLowerCase() &&
      String(prev.status || "").toLowerCase() === st.toLowerCase()
    ) {
      return;
    }
    await db.execute(sql`
      INSERT INTO gstin_status_history (gstin, taxpayer_type, status, effective_from, source)
      VALUES (${cleanGstin}, ${tp}, ${st}, ${eff}, ${String(params.source || "API").slice(0, 40)})
    `);
  } catch {
    // Non-fatal best-effort history tracking
  }
}

export async function getGstinStatusHistory(gstin: string): Promise<GstinStatusHistoryItem[]> {
  const cleanGstin = (gstin || "").trim().toUpperCase();
  if (!/^[0-9A-Z]{15}$/.test(cleanGstin)) return [];
  await ensureGstinStatusHistoryTable();
  try {
    const res = await db.execute(sql`
      SELECT gstin, taxpayer_type, status, effective_from, source, recorded_at
      FROM gstin_status_history
      WHERE gstin = ${cleanGstin}
      ORDER BY recorded_at DESC, id DESC
      LIMIT 25
    `);
    return (res.rows ?? []).map((r) => {
      const row = r as Record<string, unknown>;
      return {
        gstin: String(row.gstin || cleanGstin),
        taxpayerType: String(row.taxpayer_type || ""),
        status: String(row.status || ""),
        effectiveFrom: String(row.effective_from || ""),
        source: String(row.source || ""),
        recordedAt: row.recorded_at ? new Date(String(row.recorded_at)).toISOString() : "",
      };
    });
  } catch {
    return [];
  }
}

export async function ensureUdyamCacheTable(): Promise<void> {
  if (udyamCacheReady) return;
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS udyam_directory_cache (
        reg_no TEXT PRIMARY KEY,
        enterprise_name TEXT NOT NULL DEFAULT '',
        enterprise_type TEXT NOT NULL DEFAULT '',
        activity_type TEXT NOT NULL DEFAULT '',
        organization_type TEXT NOT NULL DEFAULT '',
        address TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL DEFAULT '',
        pincode TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        date_of_reg TEXT NOT NULL DEFAULT '',
        type_history JSONB NOT NULL DEFAULT '[]'::jsonb,
        raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    udyamCacheReady = true;
  } catch {
    // Non-fatal
  }
}

export async function getCachedUdyamProfile(regNo: string): Promise<Record<string, unknown> | null> {
  const clean = (regNo || "").trim().toUpperCase();
  if (!/^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/.test(clean)) return null;
  await ensureUdyamCacheTable();
  try {
    const res = await db.execute(sql`
      SELECT reg_no, enterprise_name, enterprise_type, activity_type, organization_type,
             address, state, pincode, email, date_of_reg, type_history, raw_payload, updated_at
      FROM udyam_directory_cache
      WHERE reg_no = ${clean}
      LIMIT 1
    `);
    return (res.rows?.[0] as Record<string, unknown> | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function saveCachedUdyamProfile(p: {
  regNo: string;
  enterpriseName: string;
  enterpriseType: string;
  activityType: string;
  organizationType: string;
  address: string;
  state: string;
  pincode: string;
  email: string;
  dateOfReg: string;
  typeHistory: unknown[];
  rawPayload: unknown;
}): Promise<void> {
  const clean = (p.regNo || "").trim().toUpperCase();
  if (!/^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/.test(clean)) return;
  await ensureUdyamCacheTable();
  try {
    await db.execute(sql`
      INSERT INTO udyam_directory_cache
        (reg_no, enterprise_name, enterprise_type, activity_type, organization_type,
         address, state, pincode, email, date_of_reg, type_history, raw_payload, updated_at)
      VALUES
        (${clean}, ${p.enterpriseName}, ${p.enterpriseType}, ${p.activityType}, ${p.organizationType},
         ${p.address}, ${p.state}, ${p.pincode}, ${p.email}, ${p.dateOfReg},
         ${JSON.stringify(p.typeHistory ?? [])}::jsonb, ${JSON.stringify(p.rawPayload ?? {})}::jsonb, NOW())
      ON CONFLICT (reg_no) DO UPDATE SET
        enterprise_name = EXCLUDED.enterprise_name,
        enterprise_type = EXCLUDED.enterprise_type,
        activity_type = EXCLUDED.activity_type,
        organization_type = EXCLUDED.organization_type,
        address = EXCLUDED.address,
        state = EXCLUDED.state,
        pincode = EXCLUDED.pincode,
        email = EXCLUDED.email,
        date_of_reg = EXCLUDED.date_of_reg,
        type_history = EXCLUDED.type_history,
        raw_payload = EXCLUDED.raw_payload,
        updated_at = NOW()
    `);
  } catch {
    // Non-fatal
  }
}

export function inferPartyRegTypeFromTaxpayerType(taxpayerType?: string | null): "Regular" | "Composition" | "SEZ" {
  const tt = String(taxpayerType || "").toLowerCase();
  if (/composition/.test(tt)) return "Composition";
  if (/\bsez\b|special\s+economic/.test(tt)) return "SEZ";
  return "Regular";
}
