import { NextResponse, connection } from "next/server";
import { eq } from "drizzle-orm";
import { db, entities, partyProfiles } from "@/db";
import { requireSessionUser } from "@/lib/auth/server";
import { lookupGstin, validateGstinOrPanZeroToken } from "@/lib/gst";

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const gstin = (url.searchParams.get("gstin") ?? "").trim().toUpperCase();
  const pan = (url.searchParams.get("pan") ?? "").trim().toUpperCase();
  const mode = url.searchParams.get("mode") ?? (url.searchParams.get("zeroToken") === "true" ? "local" : "api");

  if (!gstin && !pan) {
    return NextResponse.json({ error: "gstin or pan query parameter required" }, { status: 400 });
  }

  // Zero-token / Free Agent mode: Check saved PostgreSQL cache + offline GSTIN/PAN checksum/state/type decode (NO paid API key used!)
  if (mode === "local" || pan) {
    const offline = validateGstinOrPanZeroToken(gstin || pan);
    if (gstin.length === 15) {
      const [cachedParty] = await db
        .select()
        .from(partyProfiles)
        .where(eq(partyProfiles.gstin, gstin))
        .limit(1);
      if (cachedParty) {
        return NextResponse.json({
          ...offline,
          ok: true,
          source: "DB_CACHE",
          tradeName: cachedParty.name,
          legalName: cachedParty.name,
          address: cachedParty.address,
          stateName: cachedParty.state || offline.stateName,
          pincode: cachedParty.pincode,
          pan: cachedParty.pan || gstin.slice(2, 12),
          status: "Cached Verified",
        });
      }
      const [cachedEntity] = await db
        .select()
        .from(entities)
        .where(eq(entities.gstin, gstin))
        .limit(1);
      if (cachedEntity) {
        return NextResponse.json({
          ...offline,
          ok: true,
          source: "DB_ENTITY_CACHE",
          tradeName: cachedEntity.name,
          legalName: cachedEntity.name,
          address: cachedEntity.address,
          stateName: offline.stateName,
          pincode: cachedEntity.pincode,
          pan: gstin.slice(2, 12),
          status: "Cached Verified",
        });
      }
    }
    return NextResponse.json(
      { ...offline, source: "ZERO_TOKEN_AGENT" },
      { status: offline.ok ? 200 : 400 }
    );
  }

  // Explicit API Key mode (triggered only when operator clicks the Fetch API button)
  const result = await lookupGstin(gstin);
  return NextResponse.json({ ...result, source: "GSTIN_API_KEY" }, { status: result.ok ? 200 : 400 });
}
