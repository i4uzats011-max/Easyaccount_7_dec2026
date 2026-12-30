import crypto from "crypto";
import { NextResponse, connection } from "next/server";
import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { db, developerCredentials } from "@/db";
import { csvSafeCell } from "@/lib/csv-safe";
import { getGstApiUsageDashboard } from "@/lib/gst-api-usage";

const DEV_COOKIE_NAME = "__finledger_dev_session";

function getSigningKey(): Buffer | null {
  const raw = process.env.NEON_AUTH_COOKIE_SECRET || process.env.DATABASE_URL || "";
  if (!raw) return null;
  return crypto.createHash("sha256").update(`dev-portal:${raw}`).digest();
}

function verifyDevCookie(token: string | undefined): { id: string; devId: string; exp: number } | null {
  if (!token || !token.includes(".")) return null;
  const key = getSigningKey();
  if (!key) return null;
  const [data, sig] = token.split(".");
  if (!data || !sig) return null;
  const expectedSig = crypto.createHmac("sha256", key).update(data).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as {
      id: string;
      devId: string;
      exp: number;
    };
    if (!parsed.id || !parsed.devId || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  await connection();
  const cookieStore = await cookies();
  const parsed = verifyDevCookie(cookieStore.get(DEV_COOKIE_NAME)?.value);
  if (!parsed) {
    return NextResponse.json({ error: "Developer Portal login required" }, { status: 401 });
  }
  const [dev] = await db
    .select({ id: developerCredentials.id, is_active: developerCredentials.is_active })
    .from(developerCredentials)
    .where(eq(developerCredentials.id, parsed.id))
    .limit(1);
  if (!dev || !dev.is_active) {
    return NextResponse.json({ error: "Developer account inactive" }, { status: 403 });
  }

  const url = new URL(request.url);
  const days = Number(url.searchParams.get("days") || "30") || 30;
  const rawRate = url.searchParams.get("rate");
  const creditRateInr = rawRate && Number(rawRate) > 0 ? Number(rawRate) : undefined;
  const tenantId = url.searchParams.get("tenantId") || undefined;
  const actorEmail = url.searchParams.get("actorEmail") || undefined;
  const action = url.searchParams.get("action") || undefined;
  const billableOnly = url.searchParams.get("billableOnly") === "true";
  const search = url.searchParams.get("search") || undefined;
  const exportCsv = url.searchParams.get("exportCsv") === "true";
  const limit = exportCsv ? 500 : Number(url.searchParams.get("limit") || "150") || 150;

  const data = await getGstApiUsageDashboard({
    days,
    creditRateInr,
    tenantId,
    actorEmail,
    action,
    billableOnly,
    search,
    limit,
  });

  if (exportCsv) {
    const headers = [
      "Timestamp (IST)",
      "Tenant",
      "Company Code",
      "User Email",
      "Action",
      "API Path",
      "Method",
      "Target GSTIN / Ref",
      "HTTP Status",
      "Mode",
      "Key Source",
      "Credits Used",
      `Cost (INR @ Rs ${data.creditRateInr.toFixed(2)}/cr)`,
      "Credit Source",
      "Latency (ms)",
      "Attempts",
      "Error",
    ];
    const lines = [
      headers.join(","),
      ...data.recentLogs.map((l) => {
        const istTs = l.createdAt
          ? new Date(new Date(l.createdAt).getTime() + 5.5 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 19)
          : "";
        const modeLabel = l.isCacheHit ? "CACHE (FREE)" : l.isTestMode ? "SANDBOX (FREE)" : l.ok ? "LIVE" : "LIVE_ERR";
        return [
          istTs,
          l.tenantName,
          l.entityCode,
          l.actorEmail || "unknown",
          l.actionName,
          l.apiPath,
          l.httpMethod,
          l.targetRef,
          String(l.httpStatus),
          modeLabel,
          l.apiKeySource,
          l.creditsUsed.toFixed(2),
          l.costInr.toFixed(2),
          l.creditSource,
          String(l.latencyMs),
          String(l.attempts),
          l.errorMessage,
        ]
          .map(csvSafeCell)
          .join(",");
      }),
    ];
    const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    return new NextResponse("\uFEFF" + lines.join("\n"), {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="GST_API_Usage_Ledger_${todayIst}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  }

  return NextResponse.json({ ok: true, ...data });
}
