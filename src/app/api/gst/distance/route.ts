import { NextResponse, connection } from "next/server";
import { requireSessionUser } from "@/lib/auth/server";
import { calculatePinToPinDistance } from "@/lib/pincode-distance";

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const fromPincode = url.searchParams.get("fromPincode") ?? url.searchParams.get("fromPin") ?? "";
  const toPincode = url.searchParams.get("toPincode") ?? url.searchParams.get("toPin") ?? "";
  const bypassCache = url.searchParams.get("recalculate") === "true";
  const isOdc = url.searchParams.get("odc") === "true";

  const result = await calculatePinToPinDistance(fromPincode, toPincode, {
    bypassCache,
    isOdc,
  });

  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });

  const fromPincode = String(body.fromPincode ?? body.fromPin ?? "");
  const toPincode = String(body.toPincode ?? body.toPin ?? "");
  const bypassCache = Boolean(body.recalculate);
  const isOdc = Boolean(body.isOdc);

  const result = await calculatePinToPinDistance(fromPincode, toPincode, {
    bypassCache,
    isOdc,
  });

  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
