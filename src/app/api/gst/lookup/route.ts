import { NextResponse, connection } from "next/server";
import { and, eq, or } from "drizzle-orm";
import { db, entities, gstinDirectoryCache, partyProfiles, tenantMembers, tenants } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { lookupGstin, validateGstinOrPanZeroToken } from "@/lib/gst";
import { recordGstApiCall, runWithGstApiContext } from "@/lib/gst-api-usage";
import { verifyGstinCacheFirst } from "@/lib/gstin-cache-verifier";
import { getGstinStatusHistory, recordGstinStatusSnapshot } from "@/lib/gstin-status-history";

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
        const statusHistory = await getGstinStatusHistory(gstin);
        void recordGstApiCall({
          tenantId: verifiedTenantId || null,
          actorUserId: user.id,
          actorEmail: user.email || "",
          actionName: "gstin_lookup_cache",
          apiPath: `/v1/gstin/${gstin}`,
          httpMethod: "GET",
          httpStatus: 200,
          ok: true,
          isCacheHit: true,
          targetRef: gstin,
          sourceRoute: "api/gst/lookup",
        });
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
          statusHistory,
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
      void recordGstApiCall({
        tenantId: verifiedTenantId || null,
        actorUserId: user.id,
        actorEmail: user.email || "",
        actionName: "gstin_lookup_cache",
        apiPath: `/v1/gstin/${gstin}`,
        httpMethod: "GET",
        httpStatus: 200,
        ok: true,
        isCacheHit: true,
        targetRef: gstin,
        sourceRoute: "api/gst/lookup",
      });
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
  const result = await runWithGstApiContext(
    {
      tenantId: verifiedTenantId || null,
      userId: user.id,
      userEmail: user.email || "",
      action: forceRefresh ? "gstin_lookup_refresh" : "gstin_lookup",
      targetRef: gstin,
      isTestMode: false,
      sourceRoute: "api/gst/lookup",
    },
    () => lookupGstin(gstin)
  );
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
    await recordGstinStatusSnapshot({
      gstin: result.gstin,
      taxpayerType: result.taxpayerType,
      status: result.status,
      effectiveFrom: result.regDate,
      source: "GSTIN_API",
    });
  }
  const statusHistory = result.ok ? await getGstinStatusHistory(gstin) : [];
  return NextResponse.json(
    {
      ...offline,
      ...result,
      statusHistory,
      source: "GSTIN_API_KEY",
    },
    { status: result.ok ? 200 : 400 }
  );
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as {
    tenantId?: string;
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

  // Authorize global GSTIN directory cache updates so read-only viewers cannot alter shared records
  if (body?.tenantId) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.tenantId)) {
      return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
    }
    const access = await ensureTenantAccess(body.tenantId, user.id, user.email).catch(() => null);
    if (!access || (!access.permissions.canCreate && access.role !== "MASTER_ADMIN")) {
      return NextResponse.json({ error: "Write permission required to update GSTIN directory cache." }, { status: 403 });
    }
  } else {
    const ownsAny = await db
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.owner_user_id, user.id))
      .limit(1);
    if (ownsAny.length === 0) {
      const memberships = await db
        .select({ role: tenantMembers.role, can_create_voucher: tenantMembers.can_create_voucher })
        .from(tenantMembers)
        .where(
          user.email
            ? or(eq(tenantMembers.user_id, user.id), eq(tenantMembers.user_email, user.email))
            : eq(tenantMembers.user_id, user.id)
        )
        .limit(20);
      const canWrite = memberships.some(
        (m) =>
          m.role === "MASTER_ADMIN" ||
          m.role === "ACCOUNTANT" ||
          m.role === "MANAGER" ||
          Boolean(m.can_create_voucher)
      );
      if (!canWrite) {
        return NextResponse.json({ error: "Write permission required to update GSTIN directory cache." }, { status: 403 });
      }
    }
  }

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
  const status = clean(body?.status, 40);
  const taxpayerType = clean(body?.taxpayerType, 80);

  const [existing] = await db
    .select()
    .from(gstinDirectoryCache)
    .where(eq(gstinDirectoryCache.gstin, gstin))
    .limit(1);

  const mergedTrade = tradeName || legalName || existing?.trade_name || existing?.legal_name || "";
  const mergedLegal = legalName || tradeName || existing?.legal_name || existing?.trade_name || "";
  const mergedAddress = address || existing?.address || "";
  const mergedStateCode = stateCode || existing?.state_code || gstin.slice(0, 2);
  const mergedStateName = stateName || existing?.state_name || offline.stateName || "";
  const mergedPincode = pincode || existing?.pincode || "";
  const mergedPan = pan || existing?.pan || gstin.slice(2, 12);
  const mergedStatus = status || existing?.status || "Active";
  const mergedType = taxpayerType || existing?.taxpayer_type || "";

  await db
    .insert(gstinDirectoryCache)
    .values({
      gstin,
      trade_name: mergedTrade,
      legal_name: mergedLegal,
      address: mergedAddress,
      state_code: mergedStateCode,
      state_name: mergedStateName,
      pincode: mergedPincode,
      pan: mergedPan,
      status: mergedStatus,
      taxpayer_type: mergedType,
    })
    .onConflictDoUpdate({
      target: gstinDirectoryCache.gstin,
      set: {
        trade_name: mergedTrade,
        legal_name: mergedLegal,
        address: mergedAddress,
        state_code: mergedStateCode,
        state_name: mergedStateName,
        pincode: mergedPincode,
        pan: mergedPan,
        status: mergedStatus,
        taxpayer_type: mergedType,
        updated_at: new Date(),
      },
    });

  await recordGstinStatusSnapshot({
    gstin,
    taxpayerType: mergedType,
    status: mergedStatus,
    source: "PORTAL_SMART_PASTE",
  });
  const statusHistory = await getGstinStatusHistory(gstin);

  return NextResponse.json({
    ...offline,
    ok: true,
    source: "PORTAL_SMART_PASTE",
    gstin,
    tradeName: mergedTrade,
    legalName: mergedLegal,
    address: mergedAddress,
    stateCode: mergedStateCode,
    stateName: mergedStateName,
    pincode: mergedPincode,
    pan: mergedPan,
    status: mergedStatus,
    statusHistory,
    taxpayerType: mergedType,
  });
}
