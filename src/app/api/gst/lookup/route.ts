import { NextResponse, connection } from "next/server";
import { eq } from "drizzle-orm";
import { db, entities, gstinDirectoryCache, partyProfiles } from "@/db";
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

  const offline = validateGstinOrPanZeroToken(gstin || pan);

  // Auto-Fetch (Zero-Cost / Public Directory Cache + Offline Checksum/PAN/State Agent)
  if (mode === "local" || pan) {
    if (gstin.length === 15) {
      const [dirHit] = await db
        .select()
        .from(gstinDirectoryCache)
        .where(eq(gstinDirectoryCache.gstin, gstin))
        .limit(1);
      if (dirHit) {
        return NextResponse.json({
          ...offline,
          ok: true,
          source: "DB_CACHE",
          tradeName: dirHit.trade_name || dirHit.legal_name,
          legalName: dirHit.legal_name || dirHit.trade_name,
          address: dirHit.address,
          stateCode: dirHit.state_code || gstin.slice(0, 2),
          stateName: dirHit.state_name || offline.stateName,
          pincode: dirHit.pincode,
          pan: dirHit.pan || gstin.slice(2, 12),
          status: dirHit.status || "Active",
          taxpayerType: dirHit.taxpayer_type || "",
        });
      }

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
      {
        ...offline,
        source: "ZERO_TOKEN_AGENT",
        captchaNote:
          "Official GST portal (services.gst.gov.in) requires interactive CAPTCHA. PAN & State decoded at zero cost; click 'API Key' once to fetch & cache full Trade Name & Address.",
      },
      { status: offline.ok ? 200 : 400 }
    );
  }

  // Explicit API Key mode (uses GSTIN_API_KEY and caches result into gstin_directory_cache)
  const result = await lookupGstin(gstin);
  if (result.ok) {
    try {
      await db
        .insert(gstinDirectoryCache)
        .values({
          gstin: result.gstin,
          trade_name: result.tradeName || "",
          legal_name: result.legalName || "",
          address: result.address || "",
          state_code: result.stateCode || result.gstin.slice(0, 2),
          state_name: result.stateName || "",
          pincode: result.pincode || "",
          pan: result.pan || result.gstin.slice(2, 12),
          status: result.status || "Active",
          taxpayer_type: result.taxpayerType || "",
        })
        .onConflictDoUpdate({
          target: gstinDirectoryCache.gstin,
          set: {
            trade_name: result.tradeName || "",
            legal_name: result.legalName || "",
            address: result.address || "",
            state_code: result.stateCode || result.gstin.slice(0, 2),
            state_name: result.stateName || "",
            pincode: result.pincode || "",
            pan: result.pan || result.gstin.slice(2, 12),
            status: result.status || "Active",
            taxpayer_type: result.taxpayerType || "",
            updated_at: new Date(),
          },
        });
    } catch {
      // Cache persistence is best-effort
    }
  }
  return NextResponse.json(
    {
      ...offline,
      ...result,
      source: "GSTIN_API_KEY",
    },
    { status: result.ok ? 200 : 400 }
  );
}
