import { NextResponse, connection } from "next/server";
import { and, desc, eq, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { vouchers } from "@/db/schema";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";

interface CachedRate {
  rate: number;
  effectiveRateDate: string;
  source: string;
  expiresAt: number;
}

const rateCache = new Map<string, CachedRate>();

function setRateCache(key: string, val: CachedRate) {
  if (rateCache.size > 500) rateCache.clear();
  rateCache.set(key, val);
}

function normalizeDate(raw: string | null): string {
  const s = (raw || "").trim().slice(0, 10);
  if (/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s)) {
    const [y, m, d] = s.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) return s;
  }
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const from = (url.searchParams.get("from") || "USD").trim().toUpperCase();
  const to = (url.searchParams.get("to") || "INR").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) {
    return NextResponse.json({ error: "Currency codes must be 3-letter ISO-4217 codes" }, { status: 400 });
  }
  const requestedDate = normalizeDate(url.searchParams.get("date"));
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const tenantId = url.searchParams.get("tenantId")?.trim() || "";
  if (tenantId) {
    if (!UUID_RE.test(tenantId)) {
      return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
    }
    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  if (from === to) {
    return NextResponse.json({
      ok: true,
      from,
      to,
      requestedDate,
      effectiveRateDate: requestedDate,
      rate: 1,
      source: "Primary Functional Currency (AS-11)",
      accountingStandard: "AS-11 / Ind AS 21",
    });
  }

  const todayIso = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const fetchDate = requestedDate > todayIso ? todayIso : requestedDate;
  const cacheKey = `${from}_${to}_${fetchDate}`;
  const cached = rateCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return NextResponse.json({
      ok: true,
      from,
      to,
      requestedDate,
      effectiveRateDate: cached.effectiveRateDate,
      rate: cached.rate,
      source: cached.source,
      accountingStandard: "AS-11 / Ind AS 21 (Transaction Date Spot Rate)",
    });
  }

  // 1. First fetch live/historical official spot rate for exact transaction date (AS-11 / Ind AS 21)
  {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const frankUrl = `https://api.frankfurter.app/${fetchDate}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
      const res = await fetch(frankUrl, { signal: controller.signal, next: { revalidate: 3600 } });
      if (res.ok) {
        const json = (await res.json()) as { date?: string; rates?: Record<string, number> };
        const fx = Number(json?.rates?.[to] || 0);
        if (fx > 0) {
          const out = {
            rate: Number(fx.toFixed(4)),
            effectiveRateDate: json.date || fetchDate,
            source: "ECB / Market Historical Reference (AS-11 Spot)",
          };
          setRateCache(cacheKey, { ...out, expiresAt: Date.now() + 6 * 3600 * 1000 });
          return NextResponse.json({
            ok: true,
            from,
            to,
            requestedDate,
            ...out,
            accountingStandard: "AS-11 / Ind AS 21 (Transaction Date Spot Rate)",
          });
        }
      }
    } catch {
      // fallback below
    } finally {
      clearTimeout(timer);
    }
  }

  // 2. Fallback to @fawazahmed0 currency-api historical CDN for exact date or latest
  for (const tag of [fetchDate, "latest"]) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const cdnUrl = `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${tag}/v1/currencies/${from.toLowerCase()}.json`;
      const res = await fetch(cdnUrl, { signal: controller.signal });
      if (res.ok) {
        const json = (await res.json()) as { date?: string } & Record<string, Record<string, number>>;
        const map = json?.[from.toLowerCase()];
        const fx = Number(map?.[to.toLowerCase()] || 0);
        if (fx > 0) {
          const out = {
            rate: Number(fx.toFixed(4)),
            effectiveRateDate: json.date || fetchDate,
            source: "Historical Currency Reference (AS-11 Spot)",
          };
          setRateCache(cacheKey, { ...out, expiresAt: Date.now() + 6 * 3600 * 1000 });
          return NextResponse.json({
            ok: true,
            from,
            to,
            requestedDate,
            ...out,
            accountingStandard: "AS-11 / Ind AS 21 (Transaction Date Spot Rate)",
          });
        }
      }
    } catch {
      // continue to DB fallback
    } finally {
      clearTimeout(timer);
    }
  }

  // 3. Fallback to closest historical posted voucher FX rate in Postgres (Tally/Customs spot history; INR base only)
  if (tenantId && to === "INR") {
    try {
      const rows = await db
        .select({
          postingDate: vouchers.posting_date,
          exchangeRate: vouchers.exchange_rate,
        })
        .from(vouchers)
        .where(
          and(
            eq(vouchers.tenant_id, tenantId),
            eq(vouchers.currency_code, from),
            eq(vouchers.status, "POSTED"),
            lte(vouchers.posting_date, fetchDate),
            sql`CAST(${vouchers.exchange_rate} AS NUMERIC) > 0 AND ABS(CAST(${vouchers.exchange_rate} AS NUMERIC) - 1) > 0.000001`
          )
        )
        .orderBy(desc(vouchers.posting_date))
        .limit(1);
      if (rows[0]) {
        const fx = Number(rows[0].exchangeRate || 0);
        if (fx > 0) {
          return NextResponse.json({
            ok: true,
            from,
            to,
            requestedDate,
            effectiveRateDate: rows[0].postingDate,
            rate: Number(fx.toFixed(4)),
            source: "Company Historical Voucher / Customs Rate (AS-11)",
            accountingStandard: "AS-11 / Ind AS 21 (Transaction Date Spot Rate)",
          });
        }
      }
    } catch {
      // final fallback
    }
  }

  const staticDefaults: Record<string, number> = {
    INR: 1,
    USD: 85.5,
    EUR: 92.4,
    GBP: 108.5,
    CNY: 11.85,
    AED: 23.28,
    JPY: 0.56,
    SGD: 63.8,
    AUD: 54.5,
    CAD: 60.2,
    CHF: 96.8,
    HKD: 11.0,
    SAR: 22.8,
    THB: 2.5,
  };
  const fromInr = staticDefaults[from];
  const toInr = staticDefaults[to];
  if (!fromInr || !toInr) {
    return NextResponse.json({
      ok: true,
      from,
      to,
      requestedDate,
      effectiveRateDate: fetchDate,
      rate: 0,
      source: "Live FX unavailable — enter spot rate manually (AS-11)",
      accountingStandard: "AS-11 / Ind AS 21 (Transaction Date Spot Rate)",
    });
  }
  const fallbackRate = Number((fromInr / toInr).toFixed(4));
  return NextResponse.json({
    ok: true,
    from,
    to,
    requestedDate,
    effectiveRateDate: fetchDate,
    rate: fallbackRate,
    source: "Configured Default Fallback (Editable)",
    accountingStandard: "AS-11 / Ind AS 21 (Transaction Date Spot Rate)",
  });
}
