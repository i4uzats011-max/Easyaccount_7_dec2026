import { NextResponse, connection } from "next/server";
import { requireSessionUser } from "@/lib/auth/server";
import { lookupGstin, validateGstinOrPanZeroToken } from "@/lib/gst";

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const gstin = url.searchParams.get("gstin") ?? "";
  const pan = url.searchParams.get("pan") ?? "";
  const zeroToken = url.searchParams.get("zeroToken") === "true";

  if (!gstin && !pan) {
    return NextResponse.json({ error: "gstin or pan query parameter required" }, { status: 400 });
  }

  if (zeroToken || pan) {
    const offline = validateGstinOrPanZeroToken(gstin || pan);
    return NextResponse.json(offline, { status: offline.ok ? 200 : 400 });
  }

  const result = await lookupGstin(gstin);
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
