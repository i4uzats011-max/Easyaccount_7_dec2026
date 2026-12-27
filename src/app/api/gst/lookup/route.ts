import { NextResponse, connection } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, entities, gstinDirectoryCache, partyProfiles } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { lookupGstin, validateGstinOrPanZeroToken } from "@/lib/gst";
import { verifyGstinCacheFirst } from "@/lib/gstin-cache-verifier";

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const gstin = (url.searchParams.get("gstin") ?? "").trim().toUpperCase();
  const pan = (url.searchParams.get("pan") ?? "").trim().toUpperCase();
  const rawTenantId = (url.searchParams.get("tenantId") ?? "").trim();
  const mode = url.searchParams.get("mode") ?? (url.searchParams.get("zeroToken") === "true" ? "local" : "api");

  if (!gstin && !pan) {
    return NextResponse.json({ error: "gstin or pan query parameter required" }, { status: 400 });
  }

  let verifiedTenantId: string | undefined;
  if (rawTenantId) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawTenantId)) {
      return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
    }
    const access = await ensureTenantAccess(rawTenantId, user.id, user.email).catch(() => null);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    verifiedTenantId = rawTenantId;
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

      if (verifiedTenantId) {
        const [cachedParty] = await db
          .select()
          .from(partyProfiles)
          .where(and(eq(partyProfiles.tenant_id, verifiedTenantId), eq(partyProfiles.gstin, gstin)))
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
          .where(and(eq(entities.tenant_id, verifiedTenantId), eq(entities.gstin, gstin)))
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
    }
    return NextResponse.json(
      {
        ...offline,
        source: "ZERO_TOKEN_AGENT",
        captchaNote:
          "Official GST portal (services.gst.gov.in) requires interactive CAPTCHA. Copy & Smart Paste taxpayer details into our modal to save for free.",
      },
      { status: offline.ok ? 200 : 400 }
    );
  }

  // Cache-first check so repeat GSTIN lookups NEVER waste paid API calls!
  const forceRefresh = url.searchParams.get("forceRefresh") === "1";
  if (!forceRefresh && gstin.length === 15) {
    const cached = await verifyGstinCacheFirst({
      gstin,
      tenantId: verifiedTenantId,
      allowPaidApi: false,
    });
    if (
      cached.ok &&
      (cached.source === "GSTIN_CACHE_DB" ||
        cached.source === "PARTY_PROFILE_DB" ||
        cached.source === "ENTITY_DB")
    ) {
      return NextResponse.json({
        ...offline,
        ...cached,
        ok: true,
        source: cached.source === "ENTITY_DB" ? "DB_ENTITY_CACHE" : "DB_CACHE",
      });
    }
  }

  // Avoid burning paid GSTIN API credits on malformed or invalid-checksum GSTINs
  if (!offline.ok) {
    return NextResponse.json(
      {
        ...offline,
        source: "ZERO_TOKEN_AGENT",
      },
      { status: 400 }
    );
  }

  // Explicit API Key mode (uses GSTIN_API_KEY only on a DB cache miss and saves permanently into gstin_directory_cache)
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

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as {
    gstin?: string;
    tradeName?: string;
    legalName?: string;
    address?: string;
    stateCode?: string;
    stateName?: string;
    pincode?: string;
    pan?: string;
    status?: string;
    taxpayerType?: string;
  } | null;

  const gstin = (body?.gstin ?? "").trim().toUpperCase();
  const offline = validateGstinOrPanZeroToken(gstin);
  if (gstin.length !== 15 || !offline.ok) {
    return NextResponse.json(
      { error: "Valid 15-character GSTIN is required to save portal cache." },
      { status: 400 }
    );
  }

  const clean = (v: unknown, max: number) =>
    String(v ?? "").replace(/[\u0000-\u001F\u007F]+/g, " ").trim().slice(0, max);
  const tradeName = clean(body?.tradeName, 200);
  const legalName = clean(body?.legalName, 200);
  const address = clean(body?.address, 500);
  const stateCode = clean(body?.stateCode ?? gstin.slice(0, 2), 2);
  const stateName = clean(body?.stateName ?? offline.stateName, 80);
  const pincode = (body?.pincode ?? "").replace(/\D/g, "").slice(0, 6);
  const pan = (body?.pan ?? gstin.slice(2, 12)).trim().toUpperCase().slice(0, 10);
  const status = clean(body?.status ?? "Active", 40) || "Active";
  const taxpayerType = clean(body?.taxpayerType, 80);

  await db
    .insert(gstinDirectoryCache)
    .values({
      gstin,
      trade_name: tradeName || legalName,
      legal_name: legalName || tradeName,
      address,
      state_code: stateCode,
      state_name: stateName,
      pincode,
      pan,
      status,
      taxpayer_type: taxpayerType,
    })
    .onConflictDoUpdate({
      target: gstinDirectoryCache.gstin,
      set: {
        trade_name: tradeName || legalName,
        legal_name: legalName || tradeName,
        address,
        state_code: stateCode,
        state_name: stateName,
        pincode,
        pan,
        status,
        taxpayer_type: taxpayerType,
        updated_at: new Date(),
      },
    });

  return NextResponse.json({
    ...offline,
    ok: true,
    source: "PORTAL_SMART_PASTE",
    gstin,
    tradeName: tradeName || legalName,
    legalName: legalName || tradeName,
    address,
    stateCode,
    stateName,
    pincode,
    pan,
    status,
    taxpayerType,
  });
}
