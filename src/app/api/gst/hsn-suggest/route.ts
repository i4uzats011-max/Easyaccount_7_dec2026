import { NextResponse, connection } from "next/server";
import { requireSessionUser } from "@/lib/auth/server";
import { callGstinApi } from "@/lib/gst";
import { predictHsnLocally } from "@/lib/hsn-ml";

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const query = (url.searchParams.get("q") ?? "").trim();
  if (!query) {
    return NextResponse.json({ error: "q (item description) is required" }, { status: 400 });
  }

  const localPredictions = predictHsnLocally(query, 5);

  let remoteMatches: Array<{ hsn: string; description: string; source: "GSTINAPI_HSN" }> = [];
  if (process.env.GSTIN_API_KEY) {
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
    suggestions: localPredictions,
    officialHsnResults: remoteMatches,
  });
}
