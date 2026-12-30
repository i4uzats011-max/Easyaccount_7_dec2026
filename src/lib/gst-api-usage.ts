import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import { db } from "@/db";

export interface GstApiCallContext {
  tenantId?: string | null;
  entityId?: string | null;
  userId?: string | null;
  userEmail?: string | null;
  action?: string;
  targetRef?: string;
  isTestMode?: boolean;
  sourceRoute?: string;
  gstin?: string;
  retPeriod?: string;
  returnType?: string;
}

const gstApiContextStorage = new AsyncLocalStorage<GstApiCallContext>();

export function runWithGstApiContext<T>(ctx: GstApiCallContext, fn: () => T): T {
  const prev = gstApiContextStorage.getStore();
  return gstApiContextStorage.run({ ...(prev ?? {}), ...ctx }, fn);
}

export function getGstApiContext(): GstApiCallContext | undefined {
  return gstApiContextStorage.getStore();
}

export function getDefaultCreditRateInr(): number {
  const raw = Number(process.env.GST_API_CREDIT_COST_INR || process.env.GST_API_COST_INR || "0.5");
  return Number.isFinite(raw) && raw > 0 ? Number(raw.toFixed(4)) : 0.5;
}

export const GSTINAPI_CREDIT_SCHEDULE = [
  { category: "DB Cache / Sandbox / Validate / 5xx Error", credits: 0, note: "Free — never billed by gstinapi.in" },
  { category: "GSTIN Search / Returns History / E-Way Details / 4xx Rejection", credits: 1, note: "1 credit per network call" },
  { category: "Complete GSTIN Profile / Cancel E-Way Bill / Cancel IRN", credits: 2, note: "2 credits per successful call" },
  { category: "Generate / Update / Extend / Close / Consolidate E-Way Bill", credits: 3, note: "3 credits per successful document" },
  { category: "Generate E-Invoice IRN (+ optional combined E-Way Bill)", credits: 3, note: "3 credits once (combined payload)" },
  { category: "GSTR-2B Fetch & Purchase Register Reconciliation", credits: 40, note: "40 credits per GSTIN + period" },
] as const;

export function estimateGstApiCredits(params: {
  path: string;
  method: string;
  actionName?: string;
  ok: boolean;
  httpStatus: number;
  isTestMode?: boolean;
  isCacheHit?: boolean;
}): { credits: number; billable: boolean; creditSource: string } {
  if (params.isCacheHit) {
    return { credits: 0, billable: false, creditSource: "FREE_CACHE" };
  }
  if (params.isTestMode) {
    return { credits: 0, billable: false, creditSource: "FREE_SANDBOX" };
  }
  const p = String(params.path || "").toLowerCase();
  const a = String(params.actionName || "").toLowerCase();

  // Local syntax/arithmetic validation endpoints are free on gstinapi.in
  if (p.endsWith("/validate") || a.includes("validate")) {
    return { credits: 0, billable: false, creditSource: "ESTIMATED_DOCS" };
  }
  // Missing key, network timeout, or upstream 5xx gateway error is never charged
  if (params.httpStatus <= 0 || params.httpStatus >= 500) {
    return { credits: 0, billable: false, creditSource: "FREE_GATEWAY_ERR" };
  }
  // GSTR-2B pull & reconciliation (40 credits per GSTIN+period)
  if (p.includes("gstr2b") || a.includes("gstr2b") || a.includes("2b_reconcil")) {
    return params.ok
      ? { credits: 40, billable: true, creditSource: "ESTIMATED_DOCS" }
      : { credits: 1, billable: true, creditSource: "ESTIMATED_DOCS" };
  }
  // Cancellation endpoints (2 credits on success, 1 credit on govt 4xx rejection)
  if (p.includes("/cancel") || a.includes("cancel")) {
    return params.ok
      ? { credits: 2, billable: true, creditSource: "ESTIMATED_DOCS" }
      : { credits: 1, billable: true, creditSource: "ESTIMATED_DOCS" };
  }
  // Document mutation endpoints: E-Way Bill / IRN Generate, Update, Extend, Reject, Close, Consolidate
  const isDocMutation =
    p.includes("/ewaybill/generate") ||
    p.includes("/ewaybill/consolidate") ||
    p.includes("/ewaybill/update") ||
    p.includes("/ewaybill/extend") ||
    p.includes("/ewaybill/reject") ||
    p.includes("/ewaybill/close") ||
    p.includes("/einvoice/generate") ||
    a.includes("ewaybill_generate") ||
    a.includes("ewaybill_from_irn") ||
    a.includes("einvoice_generate") ||
    a.includes("consolidat") ||
    a.includes("update_part") ||
    a.includes("update_vehicle") ||
    a.includes("extend") ||
    a.includes("reject") ||
    a.includes("close");
  if (isDocMutation) {
    return params.ok
      ? { credits: 3, billable: true, creditSource: "ESTIMATED_DOCS" }
      : { credits: 1, billable: true, creditSource: "ESTIMATED_DOCS" };
  }
  // Complete GSTIN Profile (2 credits)
  if (p.includes("/profile") || p.includes("/complete") || a.includes("complete_profile")) {
    return params.ok
      ? { credits: 2, billable: true, creditSource: "ESTIMATED_DOCS" }
      : { credits: 1, billable: true, creditSource: "ESTIMATED_DOCS" };
  }
  // Standard lookup / returns history / E-Way details / by-date (1 credit per network call)
  return { credits: 1, billable: true, creditSource: "ESTIMATED_DOCS" };
}

export function extractTargetRefFromPath(path: string): string {
  const clean = String(path || "").split("?")[0];
  const gstinMatch = clean.match(/[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]/i);
  if (gstinMatch) return gstinMatch[0].toUpperCase();
  const ewbMatch = clean.match(/\b[1-9][0-9]{11}\b/);
  if (ewbMatch) return ewbMatch[0];
  return "";
}

export function sanitizeApiPath(path: string): string {
  const raw = String(path || "").trim();
  const [base, qs] = raw.split("?");
  if (!qs) return base.slice(0, 220);
  const keep = qs
    .split("&")
    .filter((kv) => !/(key|token|pass|secret|otp|auth)/i.test(kv.split("=")[0] || ""))
    .join("&");
  return (keep ? `${base}?${keep}` : base).slice(0, 220);
}

let usageTableReady = false;
export async function ensureGstApiUsageTable(): Promise<void> {
  if (usageTableReady) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS gst_api_usage_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid REFERENCES tenants(id) ON DELETE SET NULL,
      entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
      actor_user_id text NOT NULL DEFAULT '',
      actor_email text NOT NULL DEFAULT '',
      provider text NOT NULL DEFAULT 'gstinapi.in',
      action_name text NOT NULL DEFAULT '',
      api_path text NOT NULL,
      http_method text NOT NULL DEFAULT 'GET',
      http_status integer NOT NULL DEFAULT 0,
      ok boolean NOT NULL DEFAULT false,
      is_test_mode boolean NOT NULL DEFAULT false,
      is_cache_hit boolean NOT NULL DEFAULT false,
      is_billable boolean NOT NULL DEFAULT false,
      credits_used numeric(10,2) NOT NULL DEFAULT 0,
      credit_rate_inr numeric(10,4) NOT NULL DEFAULT 0.5000,
      cost_inr numeric(12,4) NOT NULL DEFAULT 0,
      credit_source text NOT NULL DEFAULT 'ESTIMATED_DOCS',
      attempts integer NOT NULL DEFAULT 1,
      latency_ms integer NOT NULL DEFAULT 0,
      target_ref text NOT NULL DEFAULT '',
      api_key_source text NOT NULL DEFAULT 'PLATFORM_ENV',
      error_message text NOT NULL DEFAULT '',
      source_route text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS idx_gst_api_usage_created ON gst_api_usage_logs (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_gst_api_usage_tenant ON gst_api_usage_logs (tenant_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_gst_api_usage_actor ON gst_api_usage_logs (actor_email, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_gst_api_usage_action ON gst_api_usage_logs (action_name, created_at DESC);
  `);
  usageTableReady = true;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RecordGstApiCallInput {
  tenantId?: string | null;
  entityId?: string | null;
  actorUserId?: string | null;
  actorEmail?: string | null;
  provider?: string;
  actionName?: string;
  apiPath: string;
  httpMethod?: string;
  httpStatus: number;
  ok: boolean;
  isTestMode?: boolean;
  isCacheHit?: boolean;
  creditsOverride?: number | null;
  creditSourceOverride?: string;
  attempts?: number;
  latencyMs?: number;
  targetRef?: string;
  apiKeySource?: "PLATFORM_ENV" | "TENANT_CUSTOM" | "NONE";
  errorMessage?: string;
  sourceRoute?: string;
}

export async function recordGstApiCall(input: RecordGstApiCallInput): Promise<void> {
  try {
    await ensureGstApiUsageTable();
    const ctx = getGstApiContext();
    const tenantIdRaw = input.tenantId ?? ctx?.tenantId ?? null;
    const entityIdRaw = input.entityId ?? ctx?.entityId ?? null;
    const tenantId = tenantIdRaw && UUID_RE.test(tenantIdRaw) ? tenantIdRaw : null;
    const entityId = entityIdRaw && UUID_RE.test(entityIdRaw) ? entityIdRaw : null;
    const actorUserId = String(input.actorUserId ?? ctx?.userId ?? "").slice(0, 128);
    const actorEmail = String(input.actorEmail ?? ctx?.userEmail ?? "").slice(0, 160);
    const isTestMode = Boolean(input.isTestMode ?? ctx?.isTestMode ?? false);
    const isCacheHit = Boolean(input.isCacheHit ?? false);
    const actionName = String(input.actionName || ctx?.action || sanitizeApiPath(input.apiPath)).slice(0, 80);
    const cleanPath = sanitizeApiPath(input.apiPath);
    const method = String(input.httpMethod || "GET").toUpperCase().slice(0, 10);
    const targetRef = String(input.targetRef || ctx?.targetRef || extractTargetRefFromPath(cleanPath)).slice(0, 64);
    const sourceRoute = String(input.sourceRoute || ctx?.sourceRoute || "").slice(0, 80);
    const errorMessage = String(input.errorMessage || "").replace(/[\u0000-\u001F\u007F]+/g, " ").slice(0, 300);

    const est = estimateGstApiCredits({
      path: cleanPath,
      method,
      actionName,
      ok: input.ok,
      httpStatus: input.httpStatus,
      isTestMode,
      isCacheHit,
    });
    const hasOverride = typeof input.creditsOverride === "number" && Number.isFinite(input.creditsOverride) && input.creditsOverride >= 0;
    const creditsUsed = hasOverride ? Number(input.creditsOverride!.toFixed(2)) : est.credits;
    const isBillable = hasOverride ? creditsUsed > 0 : est.billable;
    const creditSource = hasOverride ? (input.creditSourceOverride || "PROVIDER_BODY") : est.creditSource;
    const creditRateInr = getDefaultCreditRateInr();
    const costInr = Number((creditsUsed * creditRateInr).toFixed(4));

    await db.execute(sql`
      INSERT INTO gst_api_usage_logs (
        tenant_id, entity_id, actor_user_id, actor_email, provider, action_name,
        api_path, http_method, http_status, ok, is_test_mode, is_cache_hit, is_billable,
        credits_used, credit_rate_inr, cost_inr, credit_source, attempts, latency_ms,
        target_ref, api_key_source, error_message, source_route
      ) VALUES (
        ${tenantId ? sql`${tenantId}::uuid` : sql`NULL`},
        ${entityId ? sql`${entityId}::uuid` : sql`NULL`},
        ${actorUserId}, ${actorEmail}, ${input.provider || "gstinapi.in"}, ${actionName},
        ${cleanPath}, ${method}, ${Math.max(0, Math.round(input.httpStatus || 0))}, ${Boolean(input.ok)},
        ${isTestMode}, ${isCacheHit}, ${isBillable},
        ${creditsUsed}, ${creditRateInr}, ${costInr}, ${creditSource},
        ${Math.max(1, Math.round(input.attempts || 1))},
        ${Math.max(0, Math.round(input.latencyMs || 0))},
        ${targetRef}, ${input.apiKeySource || "PLATFORM_ENV"}, ${errorMessage}, ${sourceRoute}
      )
    `);
  } catch (err) {
    console.warn("[gst-api-usage] log skipped:", err instanceof Error ? err.message : err);
  }
}

function rowsOf(res: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(res)) return res as Array<Record<string, unknown>>;
  if (res && typeof res === "object" && "rows" in res && Array.isArray((res as { rows?: unknown }).rows)) {
    return (res as { rows: Array<Record<string, unknown>> }).rows;
  }
  return [];
}

function istDateKey(d: Date): string {
  return new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

export async function getGstApiUsageDashboard(opts?: {
  days?: number;
  creditRateInr?: number;
  tenantId?: string;
  actorEmail?: string;
  action?: string;
  billableOnly?: boolean;
  search?: string;
  limit?: number;
}) {
  await ensureGstApiUsageTable();
  const days = Math.min(180, Math.max(7, Math.round(opts?.days || 30)));
  const rate =
    typeof opts?.creditRateInr === "number" && Number.isFinite(opts.creditRateInr) && opts.creditRateInr > 0
      ? Number(opts.creditRateInr.toFixed(4))
      : getDefaultCreditRateInr();
  const sinceIso = new Date(Date.now() - days * 86_400_000).toISOString();
  const todayIst = istDateKey(new Date());
  const limit = Math.min(500, Math.max(20, Math.round(opts?.limit || 150)));

  const conds: ReturnType<typeof sql>[] = [sql`l.created_at >= ${sinceIso}::timestamptz`];
  if (opts?.tenantId && UUID_RE.test(opts.tenantId)) {
    conds.push(sql`l.tenant_id = ${opts.tenantId}::uuid`);
  }
  if (opts?.actorEmail) {
    conds.push(sql`LOWER(l.actor_email) = ${opts.actorEmail.trim().toLowerCase()}`);
  }
  if (opts?.action) {
    conds.push(sql`LOWER(l.action_name) = ${opts.action.trim().toLowerCase()}`);
  }
  if (opts?.billableOnly) {
    conds.push(sql`l.is_billable = true`);
  }
  if (opts?.search?.trim()) {
    const pat = `%${opts.search.trim()}%`;
    conds.push(sql`(l.target_ref ILIKE ${pat} OR l.action_name ILIKE ${pat} OR l.api_path ILIKE ${pat} OR l.actor_email ILIKE ${pat} OR COALESCE(t.name,'') ILIKE ${pat})`);
  }
  const whereSql = sql.join(conds, sql` AND `);

  const [totRes, dayRes, tenRes, usrRes, actRes, logRes] = await Promise.all([
    db.execute(sql`
      SELECT
        COUNT(*) FILTER (WHERE NOT l.is_cache_hit AND NOT l.is_test_mode)::int AS live_calls,
        COUNT(*) FILTER (WHERE l.is_cache_hit)::int AS cache_hits,
        COUNT(*) FILTER (WHERE l.is_test_mode)::int AS sandbox_calls,
        COUNT(*) FILTER (WHERE NOT l.ok AND NOT l.is_cache_hit AND NOT l.is_test_mode)::int AS error_calls,
        COUNT(*) FILTER (WHERE l.is_billable)::int AS billable_calls,
        COALESCE(SUM(l.credits_used), 0)::float8 AS total_credits,
        COALESCE(AVG(l.latency_ms) FILTER (WHERE NOT l.is_cache_hit AND NOT l.is_test_mode), 0)::float8 AS avg_latency_ms,
        COUNT(*) FILTER (WHERE NOT l.is_cache_hit AND NOT l.is_test_mode AND (l.created_at AT TIME ZONE 'Asia/Kolkata')::date = ${todayIst}::date)::int AS today_calls,
        COALESCE(SUM(l.credits_used) FILTER (WHERE (l.created_at AT TIME ZONE 'Asia/Kolkata')::date = ${todayIst}::date), 0)::float8 AS today_credits
      FROM gst_api_usage_logs l
      LEFT JOIN tenants t ON t.id = l.tenant_id
      WHERE ${whereSql}
    `),
    db.execute(sql`
      SELECT
        TO_CHAR((l.created_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS day_key,
        COUNT(*) FILTER (WHERE NOT l.is_cache_hit AND NOT l.is_test_mode)::int AS live_calls,
        COUNT(*) FILTER (WHERE l.is_cache_hit)::int AS cache_hits,
        COUNT(*) FILTER (WHERE NOT l.ok AND NOT l.is_cache_hit AND NOT l.is_test_mode)::int AS error_calls,
        COALESCE(SUM(l.credits_used), 0)::float8 AS credits
      FROM gst_api_usage_logs l
      LEFT JOIN tenants t ON t.id = l.tenant_id
      WHERE ${whereSql}
      GROUP BY 1
      ORDER BY 1 ASC
    `),
    db.execute(sql`
      SELECT
        COALESCE(l.tenant_id::text, 'unscoped') AS tenant_id,
        COALESCE(t.name, 'Global / Unscoped') AS tenant_name,
        COUNT(*) FILTER (WHERE NOT l.is_cache_hit AND NOT l.is_test_mode)::int AS live_calls,
        COUNT(*) FILTER (WHERE l.is_cache_hit)::int AS cache_hits,
        COUNT(*) FILTER (WHERE NOT l.ok AND NOT l.is_cache_hit AND NOT l.is_test_mode)::int AS error_calls,
        COALESCE(SUM(l.credits_used), 0)::float8 AS credits,
        MAX(l.created_at) AS last_call_at
      FROM gst_api_usage_logs l
      LEFT JOIN tenants t ON t.id = l.tenant_id
      WHERE ${whereSql}
      GROUP BY 1, 2
      ORDER BY credits DESC, live_calls DESC
      LIMIT 30
    `),
    db.execute(sql`
      SELECT
        COALESCE(NULLIF(TRIM(l.actor_email), ''), 'unknown') AS actor_email,
        COUNT(*) FILTER (WHERE NOT l.is_cache_hit AND NOT l.is_test_mode)::int AS live_calls,
        COUNT(*) FILTER (WHERE l.is_cache_hit)::int AS cache_hits,
        COUNT(*) FILTER (WHERE NOT l.ok AND NOT l.is_cache_hit AND NOT l.is_test_mode)::int AS error_calls,
        COALESCE(SUM(l.credits_used), 0)::float8 AS credits,
        MAX(l.created_at) AS last_call_at
      FROM gst_api_usage_logs l
      LEFT JOIN tenants t ON t.id = l.tenant_id
      WHERE ${whereSql}
      GROUP BY 1
      ORDER BY credits DESC, live_calls DESC
      LIMIT 30
    `),
    db.execute(sql`
      SELECT
        COALESCE(NULLIF(TRIM(l.action_name), ''), l.api_path) AS action_name,
        MAX(l.api_path) AS sample_path,
        COUNT(*) FILTER (WHERE NOT l.is_cache_hit AND NOT l.is_test_mode)::int AS live_calls,
        COUNT(*) FILTER (WHERE l.is_cache_hit)::int AS cache_hits,
        COUNT(*) FILTER (WHERE NOT l.ok AND NOT l.is_cache_hit AND NOT l.is_test_mode)::int AS error_calls,
        COALESCE(AVG(l.latency_ms) FILTER (WHERE NOT l.is_cache_hit AND NOT l.is_test_mode), 0)::float8 AS avg_latency_ms,
        COALESCE(SUM(l.credits_used), 0)::float8 AS credits
      FROM gst_api_usage_logs l
      LEFT JOIN tenants t ON t.id = l.tenant_id
      WHERE ${whereSql}
      GROUP BY 1
      ORDER BY credits DESC, live_calls DESC
      LIMIT 30
    `),
    db.execute(sql`
      SELECT
        l.id,
        l.created_at,
        COALESCE(t.name, 'Global') AS tenant_name,
        COALESCE(e.company_code, '') AS entity_code,
        l.actor_email,
        l.action_name,
        l.api_path,
        l.http_method,
        l.http_status,
        l.ok,
        l.is_test_mode,
        l.is_cache_hit,
        l.is_billable,
        l.credits_used::float8 AS credits_used,
        l.credit_source,
        l.attempts,
        l.latency_ms,
        l.target_ref,
        l.api_key_source,
        l.error_message,
        l.source_route
      FROM gst_api_usage_logs l
      LEFT JOIN tenants t ON t.id = l.tenant_id
      LEFT JOIN entities e ON e.id = l.entity_id
      WHERE ${whereSql}
      ORDER BY l.created_at DESC
      LIMIT ${limit}
    `),
  ]);

  const tr = rowsOf(totRes)[0] ?? {};
  const totalCredits = Number(Number(tr.total_credits || 0).toFixed(2));
  const totalCacheHits = Number(tr.cache_hits || 0);
  const todayCredits = Number(Number(tr.today_credits || 0).toFixed(2));

  // Build contiguous day-wise series in IST so charts never skip zero-activity days
  const dayMap = new Map<string, { liveCalls: number; cacheHits: number; errors: number; credits: number }>();
  for (const r of rowsOf(dayRes)) {
    dayMap.set(String(r.day_key || ""), {
      liveCalls: Number(r.live_calls || 0),
      cacheHits: Number(r.cache_hits || 0),
      errors: Number(r.error_calls || 0),
      credits: Number(Number(r.credits || 0).toFixed(2)),
    });
  }
  const byDay: Array<{
    date: string;
    label: string;
    liveCalls: number;
    cacheHits: number;
    errors: number;
    credits: number;
    costInr: number;
    savedInr: number;
    cumulativeCostInr: number;
  }> = [];
  let runningCost = 0;
  for (let i = days - 1; i >= 0; i--) {
    const dt = new Date(Date.now() - i * 86_400_000);
    const dk = istDateKey(dt);
    const hit = dayMap.get(dk) ?? { liveCalls: 0, cacheHits: 0, errors: 0, credits: 0 };
    const costInr = Number((hit.credits * rate).toFixed(2));
    runningCost = Number((runningCost + costInr).toFixed(2));
    byDay.push({
      date: dk,
      label: `${dk.slice(8, 10)}/${dk.slice(5, 7)}`,
      liveCalls: hit.liveCalls,
      cacheHits: hit.cacheHits,
      errors: hit.errors,
      credits: hit.credits,
      costInr,
      savedInr: Number((hit.cacheHits * rate).toFixed(2)),
      cumulativeCostInr: runningCost,
    });
  }

  return {
    days,
    creditRateInr: rate,
    totals: {
      liveCalls: Number(tr.live_calls || 0),
      cacheHits: totalCacheHits,
      sandboxCalls: Number(tr.sandbox_calls || 0),
      errorCalls: Number(tr.error_calls || 0),
      billableCalls: Number(tr.billable_calls || 0),
      totalCredits,
      totalCostInr: Number((totalCredits * rate).toFixed(2)),
      totalSavedCredits: totalCacheHits,
      totalSavedInr: Number((totalCacheHits * rate).toFixed(2)),
      todayCalls: Number(tr.today_calls || 0),
      todayCredits,
      todayCostInr: Number((todayCredits * rate).toFixed(2)),
      avgLatencyMs: Math.round(Number(tr.avg_latency_ms || 0)),
    },
    byDay,
    byTenant: rowsOf(tenRes).map((r) => {
      const credits = Number(Number(r.credits || 0).toFixed(2));
      const cacheHits = Number(r.cache_hits || 0);
      return {
        tenantId: String(r.tenant_id || ""),
        tenantName: String(r.tenant_name || "Global"),
        liveCalls: Number(r.live_calls || 0),
        cacheHits,
        errors: Number(r.error_calls || 0),
        credits,
        costInr: Number((credits * rate).toFixed(2)),
        savedInr: Number((cacheHits * rate).toFixed(2)),
        lastCallAt: r.last_call_at ? String(r.last_call_at) : null,
      };
    }),
    byUser: rowsOf(usrRes).map((r) => {
      const credits = Number(Number(r.credits || 0).toFixed(2));
      const cacheHits = Number(r.cache_hits || 0);
      return {
        actorEmail: String(r.actor_email || "unknown"),
        liveCalls: Number(r.live_calls || 0),
        cacheHits,
        errors: Number(r.error_calls || 0),
        credits,
        costInr: Number((credits * rate).toFixed(2)),
        savedInr: Number((cacheHits * rate).toFixed(2)),
        lastCallAt: r.last_call_at ? String(r.last_call_at) : null,
      };
    }),
    byAction: rowsOf(actRes).map((r) => {
      const credits = Number(Number(r.credits || 0).toFixed(2));
      return {
        actionName: String(r.action_name || ""),
        samplePath: String(r.sample_path || ""),
        liveCalls: Number(r.live_calls || 0),
        cacheHits: Number(r.cache_hits || 0),
        errors: Number(r.error_calls || 0),
        avgLatencyMs: Math.round(Number(r.avg_latency_ms || 0)),
        credits,
        costInr: Number((credits * rate).toFixed(2)),
      };
    }),
    recentLogs: rowsOf(logRes).map((r) => {
      const creditsUsed = Number(Number(r.credits_used || 0).toFixed(2));
      return {
        id: String(r.id || ""),
        createdAt: String(r.created_at || ""),
        tenantName: String(r.tenant_name || "Global"),
        entityCode: String(r.entity_code || ""),
        actorEmail: String(r.actor_email || ""),
        actionName: String(r.action_name || ""),
        apiPath: String(r.api_path || ""),
        httpMethod: String(r.http_method || "GET"),
        httpStatus: Number(r.http_status || 0),
        ok: Boolean(r.ok),
        isTestMode: Boolean(r.is_test_mode),
        isCacheHit: Boolean(r.is_cache_hit),
        isBillable: Boolean(r.is_billable),
        creditsUsed,
        costInr: Number((creditsUsed * rate).toFixed(2)),
        creditSource: String(r.credit_source || "ESTIMATED_DOCS"),
        attempts: Number(r.attempts || 1),
        latencyMs: Number(r.latency_ms || 0),
        targetRef: String(r.target_ref || ""),
        apiKeySource: String(r.api_key_source || "PLATFORM_ENV"),
        errorMessage: String(r.error_message || ""),
        sourceRoute: String(r.source_route || ""),
      };
    }),
    creditSchedule: GSTINAPI_CREDIT_SCHEDULE,
  };
}
