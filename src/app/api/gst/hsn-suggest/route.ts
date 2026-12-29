import { NextResponse, connection } from "next/server";
import { requireSessionUser } from "@/lib/auth/server";
import { callGstinApi } from "@/lib/gst";
import { lookupHsnByCode } from "@/lib/hsn-catalog";
import { lookupHsnMasterFromDb } from "@/lib/hsn-master-db";
import { predictHsnLocally } from "@/lib/hsn-ml";

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const query = (url.searchParams.get("q") ?? "").trim();
  const mode = url.searchParams.get("mode") ?? "local";
  const asOfDate = (url.searchParams.get("asOfDate") ?? "").trim() || null;
  if (!query) {
    return NextResponse.json({ error: "q (item description or HSN code) is required" }, { status: 400 });
  }

  const isNumericCode = /^\d{2,8}$/.test(query);
  const dbCodeMatch = isNumericCode ? await lookupHsnMasterFromDb(query, undefined, asOfDate) : null;
  const codeMatch =
    dbCodeMatch?.found
      ? {
          hsn: dbCodeMatch.code,
          description: dbCodeMatch.description,
          gstRate: dbCodeMatch.gstRate,
          type: dbCodeMatch.type === "SAC" ? ("SERVICES" as const) : ("GOODS" as const),
          confidence: dbCodeMatch.sourceBackend === "POSTGRES_JSONB" ? 0.99 : 0.92,
          source: "ML_CLASSIFIER" as const,
          effectiveFrom: dbCodeMatch.effectiveFrom,
          notificationNo: dbCodeMatch.notificationNo,
          rateHistory: dbCodeMatch.rateHistory,
        }
      : isNumericCode
        ? lookupHsnByCode(query)
        : null;
  const localPredictions = codeMatch ? [codeMatch, ...predictHsnLocally(codeMatch.description, 4)] : predictHsnLocally(query, 5);

  let remoteMatches: Array<{ hsn: string; description: string; source: "GSTINAPI_HSN" }> = [];
  if (mode === "api" && process.env.GSTIN_API_KEY) {
    const remote = await callGstinApi(
      `/v1/hsn/search?q=${encodeURIComponent(query)}`,
      "GET"
    ).catch(() => null);
    if (remote?.ok && remote.data) {
      const list = Array.isArray((remote.data as { data?: unknown[] }).data)
        ? ((remote.data as { data: Array<Record<string, unknown>> }).data ?? [])
        : [];
      remoteMatches = list.slice(0, 5).map((item) => ({
        hsn: String(item.c ?? item.code ?? item.hsn ?? ""),
        description: String(item.n ?? item.description ?? ""),
        source: "GSTINAPI_HSN" as const,
      }));
    }
  }

  return NextResponse.json({
    query,
    mode,
    suggestions: localPredictions,
    officialHsnResults: remoteMatches,
  });
}
