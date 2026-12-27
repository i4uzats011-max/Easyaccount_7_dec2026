import crypto from "crypto";
import { NextResponse, connection } from "next/server";
import { cookies } from "next/headers";
import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  bankSuspenseEntries,
  chartOfAccounts,
  cloudStorageConnections,
  costCenters,
  db,
  developerCredentials,
  entities,
  inventoryItems,
  inventoryMovements,
  journalLines,
  manufacturingBoms,
  manufacturingOrders,
  mlModelRegistry,
  partyProfiles,
  payrollRuns,
  tdsChallans,
  tenantMembers,
  tenants,
  voucherAttachments,
  vouchers,
} from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";
import {
  checkLoginLockout,
  clearLoginFailures,
  getClientIp,
  recordLoginFailure,
} from "@/lib/security-guard";

const DEV_COOKIE_NAME = "__finledger_dev_session";
const DEV_UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_MAX_AGE_SEC = 12 * 60 * 60; // 12 hours
const EPHEMERAL_DEV_FALLBACK = crypto.randomBytes(32).toString("hex");

function getSigningKey(): Buffer {
  const raw =
    process.env.NEON_AUTH_COOKIE_SECRET ||
    process.env.DATABASE_URL ||
    (process.env.NODE_ENV === "production" ? "" : EPHEMERAL_DEV_FALLBACK);
  if (!raw) {
    throw new Error("Missing NEON_AUTH_COOKIE_SECRET / DATABASE_URL for developer session signing.");
  }
  return crypto.createHash("sha256").update(`dev-portal:${raw}`).digest();
}

export function hashDeveloperPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyDeveloperPassword(password: string, storedHash: string): boolean {
  const parts = (storedHash || "").split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hexHash] = parts;
  if (!salt || !hexHash) return false;
  try {
    const actual = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hexHash, "hex");
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function signDevToken(payload: { id: string; devId: string; exp: number }): string {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", getSigningKey()).update(data).digest("base64url");
  return `${data}.${sig}`;
}

function verifyDevToken(token: string | undefined): { id: string; devId: string; exp: number } | null {
  if (!token || !token.includes(".")) return null;
  const [data, sig] = token.split(".");
  if (!data || !sig) return null;
  const expectedSig = crypto
    .createHmac("sha256", getSigningKey())
    .update(data)
    .digest("base64url");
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

async function ensureDeveloperTableExists() {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS developer_credentials (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      dev_id text NOT NULL UNIQUE,
      display_name text NOT NULL DEFAULT 'Lead Developer',
      password_hash text NOT NULL,
      role text NOT NULL DEFAULT 'LEAD_DEVELOPER',
      is_active boolean NOT NULL DEFAULT true,
      last_login_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

async function getAuthenticatedDeveloper() {
  const cookieStore = await cookies();
  const rawToken = cookieStore.get(DEV_COOKIE_NAME)?.value;
  const parsed = verifyDevToken(rawToken);
  if (!parsed) return null;

  await ensureDeveloperTableExists();
  const [dev] = await db
    .select({
      id: developerCredentials.id,
      dev_id: developerCredentials.dev_id,
      display_name: developerCredentials.display_name,
      role: developerCredentials.role,
      is_active: developerCredentials.is_active,
      last_login_at: developerCredentials.last_login_at,
    })
    .from(developerCredentials)
    .where(eq(developerCredentials.id, parsed.id))
    .limit(1);

  if (!dev || !dev.is_active) return null;
  return dev;
}

async function collectSystemDiagnostics(tenantId: string | null) {
  const [
    tCount,
    eCount,
    vCount,
    jCount,
    pCount,
    iCount,
    mCount,
    dCount,
    unbalancedRes,
    allEntities,
    allTenants,
    recentVouchers,
    authUsersRes,
  ] = await Promise.all([
    db.select({ c: sql<number>`COUNT(*)::int` }).from(tenants),
    db.select({ c: sql<number>`COUNT(*)::int` }).from(entities),
    db.select({ c: sql<number>`COUNT(*)::int` }).from(vouchers),
    db.select({ c: sql<number>`COUNT(*)::int` }).from(journalLines),
    db.select({ c: sql<number>`COUNT(*)::int` }).from(partyProfiles),
    db.select({ c: sql<number>`COUNT(*)::int` }).from(inventoryItems),
    db.select({ c: sql<number>`COUNT(*)::int` }).from(mlModelRegistry),
    db.select({ c: sql<number>`COUNT(*)::int` }).from(developerCredentials),
    db.execute(sql`
      SELECT v.id, v.voucher_number, v.voucher_type,
        ROUND(COALESCE(SUM(jl.debit), 0), 2) AS total_dr,
        ROUND(COALESCE(SUM(jl.credit), 0), 2) AS total_cr
      FROM vouchers v
      LEFT JOIN journal_lines jl ON jl.voucher_id = v.id
      WHERE v.status = 'POSTED'
      GROUP BY v.id, v.voucher_number, v.voucher_type
      HAVING ABS(COALESCE(SUM(jl.debit), 0) - COALESCE(SUM(jl.credit), 0)) > 0.05
      LIMIT 20
    `),
    tenantId
      ? db.select().from(entities).where(eq(entities.tenant_id, tenantId))
      : db.select().from(entities).orderBy(desc(entities.created_at)).limit(40),
    db
      .select({
        id: tenants.id,
        name: tenants.name,
        code: tenants.code,
        pan: tenants.pan,
        base_currency: tenants.base_currency,
        created_at: tenants.created_at,
      })
      .from(tenants)
      .orderBy(desc(tenants.created_at))
      .limit(30),
    (tenantId
      ? db
          .select({
            id: vouchers.id,
            tenant_id: vouchers.tenant_id,
            entity_id: vouchers.entity_id,
            voucher_number: vouchers.voucher_number,
            voucher_type: vouchers.voucher_type,
            party_name: vouchers.party_name,
            posting_date: vouchers.posting_date,
            total_amount: vouchers.total_amount,
          })
          .from(vouchers)
          .where(eq(vouchers.tenant_id, tenantId))
      : db
          .select({
            id: vouchers.id,
            tenant_id: vouchers.tenant_id,
            entity_id: vouchers.entity_id,
            voucher_number: vouchers.voucher_number,
            voucher_type: vouchers.voucher_type,
            party_name: vouchers.party_name,
            posting_date: vouchers.posting_date,
            total_amount: vouchers.total_amount,
          })
          .from(vouchers)
    )
      .orderBy(desc(vouchers.created_at))
      .limit(35),
    db
      .execute(
        sql`SELECT id, email, name, "createdAt" AS created_at FROM neon_auth."user" ORDER BY "createdAt" DESC LIMIT 40`
      )
      .catch(() => ({ rows: [] })),
  ]);

  const entityAudit = allEntities.map((ent) => {
    const flags = parseEntityFeatures(ent.feature_flags, ent.is_gst_registered);
    return {
      id: ent.id,
      tenantId: ent.tenant_id,
      code: ent.company_code,
      name: ent.name,
      isGst: ent.is_gst_registered,
      hasGstin: Boolean(ent.gstin && ent.gstin.length === 15),
      hasAddress: Boolean(ent.address && ent.address.trim().length > 0),
      hasPincode: Boolean(ent.pincode && ent.pincode.trim().length === 6),
      primaryCurrency: flags.primaryCurrency?.code ?? "INR",
    };
  });

  return {
    tableCounts: {
      tenants: tCount[0]?.c ?? 0,
      entities: eCount[0]?.c ?? 0,
      vouchers: vCount[0]?.c ?? 0,
      journalLines: jCount[0]?.c ?? 0,
      parties: pCount[0]?.c ?? 0,
      inventoryItems: iCount[0]?.c ?? 0,
      mlModels: mCount[0]?.c ?? 0,
      developers: dCount[0]?.c ?? 0,
    },
    unbalancedVouchers: unbalancedRes.rows as Array<{
      id: string;
      voucher_number: string;
      voucher_type: string;
      total_dr: string;
      total_cr: string;
    }>,
    entityAudit,
    allTenants,
    recentVouchers,
    authUsers: authUsersRes.rows as Array<{
      id: string;
      email: string;
      name: string | null;
      created_at: string | null;
    }>,
    services: {
      postgres: true,
      neonAuth: Boolean(process.env.NEON_AUTH_BASE_URL && process.env.NEON_AUTH_COOKIE_SECRET),
      neonRealtime: Boolean(process.env.NEON_REALTIME_URL && process.env.NEON_REALTIME_SECRET),
      aiGateway: Boolean(process.env.NEON_AI_GATEWAY_BASE_URL && process.env.NEON_AI_GATEWAY_TOKEN),
      objectStorage: Boolean(process.env.AWS_ENDPOINT_URL_S3 && process.env.AWS_ACCESS_KEY_ID),
      gstinPortalApi: Boolean(process.env.GSTIN_API_KEY),
      googleDriveOAuth: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
    },
    commitTimestamp: new Date().toISOString(),
  };
}

export async function GET(request: Request) {
  await connection();
  await ensureDeveloperTableExists();
  const url = new URL(request.url);
  const rawTenantId = url.searchParams.get("tenantId") || null;
  const tenantId = rawTenantId && DEV_UUID_RX.test(rawTenantId) ? rawTenantId : null;
  if (rawTenantId && !tenantId) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }

  const dev = await getAuthenticatedDeveloper();
  const user = await requireSessionUser().catch(() => null);
  if (!dev && tenantId && user) {
    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const countRes = await db
    .select({ c: sql<number>`COUNT(*)::int` })
    .from(developerCredentials);
  const hasAnyDeveloper = (countRes[0]?.c ?? 0) > 0;

  if (!dev) {
    return NextResponse.json({
      authenticated: false,
      hasAnyDeveloper,
    });
  }

  const [developers, systemDiagnostics] = await Promise.all([
    db
      .select({
        id: developerCredentials.id,
        dev_id: developerCredentials.dev_id,
        display_name: developerCredentials.display_name,
        role: developerCredentials.role,
        is_active: developerCredentials.is_active,
        last_login_at: developerCredentials.last_login_at,
        created_at: developerCredentials.created_at,
      })
      .from(developerCredentials)
      .orderBy(asc(developerCredentials.created_at)),
    collectSystemDiagnostics(tenantId),
  ]);

  return NextResponse.json({
    authenticated: true,
    hasAnyDeveloper,
    developer: dev,
    developers,
    systemDiagnostics,
  });
}

export async function POST(request: Request) {
  await ensureDeveloperTableExists();
  const rawBody = await request.json().catch(() => null);
  const body = (rawBody && typeof rawBody === "object" && !Array.isArray(rawBody) ? rawBody : {}) as {
    action?: string;
    devId?: string;
    password?: string;
    newDevId?: string;
    newPassword?: string;
    displayName?: string;
    role?: string;
    targetId?: string;
    isActive?: boolean;
    tenantId?: string;
    confirmText?: string;
  };

  if (body.action === "logout") {
    const res = NextResponse.json({ ok: true, authenticated: false });
    res.cookies.set(DEV_COOKIE_NAME, "", {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 0,
    });
    return res;
  }

  if (body.action === "login") {
    const devId = (body.devId ?? "").trim();
    const password = body.password ?? "";
    if (!devId || !password) {
      return NextResponse.json({ error: "Developer ID and password are required." }, { status: 400 });
    }

    const ip = getClientIp(request);
    const lockKey = `devlogin:${ip}:${devId.toLowerCase()}`;
    const lockStatus = checkLoginLockout(lockKey);
    if (lockStatus.locked) {
      return NextResponse.json(
        { error: `Too many failed attempts. Locked for ${Math.ceil(lockStatus.retryAfterSec / 60)} min.` },
        { status: 429, headers: { "Retry-After": String(lockStatus.retryAfterSec) } }
      );
    }

    const [record] = await db
      .select()
      .from(developerCredentials)
      .where(eq(developerCredentials.dev_id, devId))
      .limit(1);

    if (!record || !record.is_active || !verifyDeveloperPassword(password, record.password_hash)) {
      recordLoginFailure(lockKey, 5, 15 * 60_000);
      return NextResponse.json(
        { error: "Invalid Developer ID or Password (verified against database)." },
        { status: 401 }
      );
    }
    clearLoginFailures(lockKey);

    await db
      .update(developerCredentials)
      .set({ last_login_at: new Date(), updated_at: new Date() })
      .where(eq(developerCredentials.id, record.id));

    const token = signDevToken({
      id: record.id,
      devId: record.dev_id,
      exp: Date.now() + SESSION_MAX_AGE_SEC * 1000,
    });

    const res = NextResponse.json({
      ok: true,
      authenticated: true,
      developer: {
        id: record.id,
        dev_id: record.dev_id,
        display_name: record.display_name,
        role: record.role,
      },
    });
    res.cookies.set(DEV_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: SESSION_MAX_AGE_SEC,
    });
    return res;
  }

  if (body.action === "bootstrap_first") {
    const countRes = await db
      .select({ c: sql<number>`COUNT(*)::int` })
      .from(developerCredentials);
    if ((countRes[0]?.c ?? 0) > 0) {
      return NextResponse.json(
        { error: "Developer account already initialized in database. Sign in instead." },
        { status: 409 }
      );
    }
    const devId = (body.devId ?? "").trim();
    const password = body.password ?? "";
    if (devId.length < 3 || password.length < 8) {
      return NextResponse.json(
        { error: "Developer ID (>=3 chars) and Password (>=8 chars) required." },
        { status: 400 }
      );
    }
    const [created] = await db
      .insert(developerCredentials)
      .values({
        dev_id: devId,
        display_name: (body.displayName ?? "Lead Developer").trim(),
        password_hash: hashDeveloperPassword(password),
        role: "LEAD_DEVELOPER",
        is_active: true,
        last_login_at: new Date(),
      })
      .returning();

    const token = signDevToken({
      id: created.id,
      devId: created.dev_id,
      exp: Date.now() + SESSION_MAX_AGE_SEC * 1000,
    });

    const res = NextResponse.json({ ok: true, authenticated: true });
    res.cookies.set(DEV_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: SESSION_MAX_AGE_SEC,
    });
    return res;
  }

  // All management actions require active database-verified Developer Session
  const dev = await getAuthenticatedDeveloper();
  if (!dev) {
    return NextResponse.json({ error: "Developer session locked. Please log in." }, { status: 401 });
  }

  if (body.action === "rotate_credentials") {
    const targetId = body.targetId || dev.id;
    if (!DEV_UUID_RX.test(targetId)) {
      return NextResponse.json({ error: "Invalid target developer UUID." }, { status: 400 });
    }
    if (targetId !== dev.id && dev.role !== "LEAD_DEVELOPER") {
      return NextResponse.json({ error: "Lead Developer role required to rotate another account." }, { status: 403 });
    }
    const nextDevId = (body.newDevId ?? "").trim();
    const nextPassword = body.newPassword ?? "";
    const nextDisplayName = (body.displayName ?? "").trim();

    if (nextDevId && nextDevId.length < 3) {
      return NextResponse.json({ error: "Developer ID must be at least 3 characters." }, { status: 400 });
    }
    if (nextPassword && nextPassword.length < 8) {
      return NextResponse.json({ error: "New password must be at least 8 characters." }, { status: 400 });
    }
    if (!nextDevId && !nextPassword && !nextDisplayName) {
      return NextResponse.json({ error: "Provide at least one field to update." }, { status: 400 });
    }

    const patch: Partial<typeof developerCredentials.$inferInsert> = {
      updated_at: new Date(),
    };
    if (nextDevId) patch.dev_id = nextDevId;
    if (nextDisplayName) patch.display_name = nextDisplayName;
    if (nextPassword) patch.password_hash = hashDeveloperPassword(nextPassword);

    let updated:
      | { id: string; dev_id: string; display_name: string; role: string }
      | undefined;
    try {
      const rows = await db
        .update(developerCredentials)
        .set(patch)
        .where(eq(developerCredentials.id, targetId))
        .returning({
          id: developerCredentials.id,
          dev_id: developerCredentials.dev_id,
          display_name: developerCredentials.display_name,
          role: developerCredentials.role,
        });
      updated = rows[0];
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("23505") || /duplicate|unique/i.test(msg)) {
        return NextResponse.json({ error: "Developer ID already exists." }, { status: 409 });
      }
      return NextResponse.json({ error: "Failed to update developer credentials." }, { status: 500 });
    }
    if (!updated) {
      return NextResponse.json({ error: "Developer account not found." }, { status: 404 });
    }

    const res = NextResponse.json({ ok: true, developer: updated });
    if (updated.id === dev.id) {
      const token = signDevToken({
        id: updated.id,
        devId: updated.dev_id,
        exp: Date.now() + SESSION_MAX_AGE_SEC * 1000,
      });
      res.cookies.set(DEV_COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: SESSION_MAX_AGE_SEC,
      });
    }
    return res;
  }

  const ALLOWED_DEV_ROLES = new Set(["LEAD_DEVELOPER", "DEVELOPER", "READ_ONLY"]);
  const requireLeadDev = () =>
    dev.role !== "LEAD_DEVELOPER"
      ? NextResponse.json({ error: "Lead Developer role required for this action." }, { status: 403 })
      : null;

  if (body.action === "create_developer") {
    const denied = requireLeadDev();
    if (denied) return denied;
    const devId = (body.newDevId ?? "").trim();
    const password = body.newPassword ?? "";
    const displayName = (body.displayName ?? "Developer").trim();
    const roleRaw = (body.role ?? "DEVELOPER").trim().toUpperCase();
    if (!ALLOWED_DEV_ROLES.has(roleRaw)) {
      return NextResponse.json({ error: "Invalid developer role." }, { status: 400 });
    }
    if (devId.length < 3 || password.length < 8) {
      return NextResponse.json(
        { error: "Developer ID (>=3 chars) and Password (>=8 chars) required." },
        { status: 400 }
      );
    }
    try {
      const [created] = await db
        .insert(developerCredentials)
        .values({
          dev_id: devId,
          display_name: displayName,
          password_hash: hashDeveloperPassword(password),
          role: roleRaw,
          is_active: true,
        })
        .returning({
          id: developerCredentials.id,
          dev_id: developerCredentials.dev_id,
          display_name: developerCredentials.display_name,
          role: developerCredentials.role,
          is_active: developerCredentials.is_active,
          created_at: developerCredentials.created_at,
        });
      return NextResponse.json({ ok: true, created }, { status: 201 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("23505") || /duplicate|unique/i.test(msg)) {
        return NextResponse.json({ error: "Developer ID already exists." }, { status: 409 });
      }
      return NextResponse.json({ error: "Failed to create developer account." }, { status: 500 });
    }
  }

  if (body.action === "toggle_developer" && body.targetId) {
    const denied = requireLeadDev();
    if (denied) return denied;
    if (!DEV_UUID_RX.test(body.targetId)) {
      return NextResponse.json({ error: "Invalid target developer UUID." }, { status: 400 });
    }
    if (body.targetId === dev.id) {
      return NextResponse.json({ error: "Cannot disable your own active developer session." }, { status: 400 });
    }
    const [updated] = await db
      .update(developerCredentials)
      .set({ is_active: Boolean(body.isActive), updated_at: new Date() })
      .where(eq(developerCredentials.id, body.targetId))
      .returning({
        id: developerCredentials.id,
        dev_id: developerCredentials.dev_id,
        is_active: developerCredentials.is_active,
      });
    if (!updated) return NextResponse.json({ error: "Developer account not found." }, { status: 404 });
    return NextResponse.json({ ok: true, updated });
  }

  if (body.action === "delete_voucher" && body.targetId) {
    const denied = requireLeadDev();
    if (denied) return denied;
    if (!DEV_UUID_RX.test(body.targetId)) {
      return NextResponse.json({ error: "Invalid voucher UUID." }, { status: 400 });
    }
    try {
      const deleted = await db.transaction(async (tx) => {
        await tx.delete(voucherAttachments).where(eq(voucherAttachments.voucher_id, body.targetId!));
        await tx
          .update(bankSuspenseEntries)
          .set({ reconciled_voucher_id: null })
          .where(eq(bankSuspenseEntries.reconciled_voucher_id, body.targetId!));
        await tx
          .update(inventoryMovements)
          .set({ voucher_id: null })
          .where(eq(inventoryMovements.voucher_id, body.targetId!));
        await tx
          .update(manufacturingOrders)
          .set({ voucher_id: null })
          .where(eq(manufacturingOrders.voucher_id, body.targetId!));
        await tx
          .update(payrollRuns)
          .set({ voucher_id: null })
          .where(eq(payrollRuns.voucher_id, body.targetId!));
        await tx.delete(journalLines).where(eq(journalLines.voucher_id, body.targetId!));
        const [v] = await tx
          .delete(vouchers)
          .where(eq(vouchers.id, body.targetId!))
          .returning({ id: vouchers.id, voucher_number: vouchers.voucher_number });
        return v;
      });
      if (!deleted) return NextResponse.json({ error: "Voucher not found." }, { status: 404 });
      return NextResponse.json({ ok: true, deleted });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to delete voucher" },
        { status: 500 }
      );
    }
  }

  if (body.action === "delete_entity" && body.targetId) {
    const denied = requireLeadDev();
    if (denied) return denied;
    if (!DEV_UUID_RX.test(body.targetId)) {
      return NextResponse.json({ error: "Invalid company UUID." }, { status: 400 });
    }
    try {
      const deleted = await db.transaction(async (tx) => {
        const entityId = body.targetId!;
        const coaRows = await tx
          .select({ id: chartOfAccounts.id })
          .from(chartOfAccounts)
          .where(eq(chartOfAccounts.entity_id, entityId));
        const coaIds = coaRows.map((c) => c.id);

        if (coaIds.length > 0) {
          await tx.delete(journalLines).where(inArray(journalLines.account_id, coaIds));
        }
        await tx.delete(journalLines).where(eq(journalLines.entity_id, entityId));
        await tx.delete(voucherAttachments).where(eq(voucherAttachments.entity_id, entityId));
        await tx.delete(bankSuspenseEntries).where(eq(bankSuspenseEntries.entity_id, entityId));
        await tx.delete(inventoryMovements).where(eq(inventoryMovements.entity_id, entityId));
        await tx.delete(manufacturingOrders).where(eq(manufacturingOrders.entity_id, entityId));
        await tx.delete(manufacturingBoms).where(eq(manufacturingBoms.entity_id, entityId));
        await tx.delete(payrollRuns).where(eq(payrollRuns.entity_id, entityId));
        await tx.delete(tdsChallans).where(eq(tdsChallans.entity_id, entityId));
        await tx
          .update(vouchers)
          .set({ counterparty_entity_id: null })
          .where(eq(vouchers.counterparty_entity_id, entityId));
        await tx.delete(vouchers).where(eq(vouchers.entity_id, entityId));
        await tx.delete(partyProfiles).where(eq(partyProfiles.entity_id, entityId));
        await tx.delete(inventoryItems).where(eq(inventoryItems.entity_id, entityId));
        await tx.delete(costCenters).where(eq(costCenters.entity_id, entityId));
        await tx.delete(chartOfAccounts).where(eq(chartOfAccounts.entity_id, entityId));
        const [ent] = await tx
          .delete(entities)
          .where(eq(entities.id, entityId))
          .returning({ id: entities.id, name: entities.name });
        return ent;
      });
      if (!deleted) return NextResponse.json({ error: "Company entity not found." }, { status: 404 });
      return NextResponse.json({ ok: true, deleted });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to delete company" },
        { status: 500 }
      );
    }
  }

  if (body.action === "delete_tenant" && body.targetId) {
    const denied = requireLeadDev();
    if (denied) return denied;
    if (!DEV_UUID_RX.test(body.targetId)) {
      return NextResponse.json({ error: "Invalid tenant UUID." }, { status: 400 });
    }
    try {
      const deleted = await db.transaction(async (tx) => {
        const tId = body.targetId!;
        await tx.delete(journalLines).where(eq(journalLines.tenant_id, tId));
        await tx.delete(voucherAttachments).where(eq(voucherAttachments.tenant_id, tId));
        await tx.delete(bankSuspenseEntries).where(eq(bankSuspenseEntries.tenant_id, tId));
        await tx.delete(inventoryMovements).where(eq(inventoryMovements.tenant_id, tId));
        await tx.delete(manufacturingOrders).where(eq(manufacturingOrders.tenant_id, tId));
        await tx.delete(manufacturingBoms).where(eq(manufacturingBoms.tenant_id, tId));
        await tx.delete(payrollRuns).where(eq(payrollRuns.tenant_id, tId));
        await tx.delete(tdsChallans).where(eq(tdsChallans.tenant_id, tId));
        await tx.delete(vouchers).where(eq(vouchers.tenant_id, tId));
        await tx.delete(partyProfiles).where(eq(partyProfiles.tenant_id, tId));
        await tx.delete(inventoryItems).where(eq(inventoryItems.tenant_id, tId));
        await tx.delete(costCenters).where(eq(costCenters.tenant_id, tId));
        await tx.delete(chartOfAccounts).where(eq(chartOfAccounts.tenant_id, tId));
        await tx.delete(cloudStorageConnections).where(eq(cloudStorageConnections.tenant_id, tId));
        await tx.delete(tenantMembers).where(eq(tenantMembers.tenant_id, tId));
        await tx.delete(entities).where(eq(entities.tenant_id, tId));
        const [ten] = await tx
          .delete(tenants)
          .where(eq(tenants.id, tId))
          .returning({ id: tenants.id, name: tenants.name });
        return ten;
      });
      if (!deleted) return NextResponse.json({ error: "Tenant group not found." }, { status: 404 });
      return NextResponse.json({ ok: true, deleted });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to delete tenant group" },
        { status: 500 }
      );
    }
  }

  if (body.action === "delete_auth_user" && body.targetId) {
    const denied = requireLeadDev();
    if (denied) return denied;
    const targetUserId = body.targetId.trim();
    if (!targetUserId || targetUserId.length > 128) {
      return NextResponse.json({ error: "Invalid user id." }, { status: 400 });
    }
    try {
      await db.transaction(async (tx) => {
        await tx.delete(tenantMembers).where(eq(tenantMembers.user_id, targetUserId));
        await tx.execute(sql`DELETE FROM neon_auth.session WHERE "userId"::text = ${targetUserId}`);
        await tx.execute(sql`DELETE FROM neon_auth.account WHERE "userId"::text = ${targetUserId}`);
        await tx.execute(sql`DELETE FROM neon_auth."user" WHERE id::text = ${targetUserId}`);
      });
      return NextResponse.json({ ok: true, deletedId: targetUserId });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to delete user login" },
        { status: 500 }
      );
    }
  }

  if (body.action === "export_tenant_json") {
    const denied = requireLeadDev();
    if (denied) return denied;
    const exportTenantId = body.tenantId;
    if (exportTenantId && !DEV_UUID_RX.test(exportTenantId)) {
      return NextResponse.json({ error: "Invalid tenant UUID." }, { status: 400 });
    }
    const [entRows, coaRows, partyRows, itemRows, voucherRows, jlRows] = await Promise.all([
      exportTenantId
        ? db.select().from(entities).where(eq(entities.tenant_id, exportTenantId))
        : db.select().from(entities),
      exportTenantId
        ? db.select().from(chartOfAccounts).where(eq(chartOfAccounts.tenant_id, exportTenantId))
        : db.select().from(chartOfAccounts),
      exportTenantId
        ? db.select().from(partyProfiles).where(eq(partyProfiles.tenant_id, exportTenantId))
        : db.select().from(partyProfiles),
      exportTenantId
        ? db.select().from(inventoryItems).where(eq(inventoryItems.tenant_id, exportTenantId))
        : db.select().from(inventoryItems),
      exportTenantId
        ? db.select().from(vouchers).where(eq(vouchers.tenant_id, exportTenantId))
        : db.select().from(vouchers),
      exportTenantId
        ? db.select().from(journalLines).where(eq(journalLines.tenant_id, exportTenantId))
        : db.select().from(journalLines),
    ]);

    return NextResponse.json({
      ok: true,
      exportedAt: new Date().toISOString(),
      tenantId: exportTenantId ?? "ALL_TENANTS",
      snapshot: {
        entities: entRows,
        chartOfAccounts: coaRows,
        partyProfiles: partyRows,
        inventoryItems: itemRows,
        vouchers: voucherRows,
        journalLines: jlRows,
      },
    });
  }

  return NextResponse.json({ error: "Unknown developer action" }, { status: 400 });
}
