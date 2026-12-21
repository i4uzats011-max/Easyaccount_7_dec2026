import crypto from "crypto";
import { NextResponse, connection } from "next/server";
import { cookies } from "next/headers";
import { asc, desc, eq, sql } from "drizzle-orm";
import {
  chartOfAccounts,
  db,
  developerCredentials,
  entities,
  inventoryItems,
  journalLines,
  mlModelRegistry,
  partyProfiles,
  tenants,
  vouchers,
} from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";

const DEV_COOKIE_NAME = "__finledger_dev_session";
const SESSION_MAX_AGE_SEC = 12 * 60 * 60; // 12 hours

function getSigningKey(): Buffer {
  const raw =
    process.env.NEON_AUTH_COOKIE_SECRET ||
    process.env.DATABASE_URL ||
    "finledger-dev-portal-hmac-fallback";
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
  const tenantId = url.searchParams.get("tenantId") || null;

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
  const body = (await request.json().catch(() => ({}))) as {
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

    const [record] = await db
      .select()
      .from(developerCredentials)
      .where(eq(developerCredentials.dev_id, devId))
      .limit(1);

    if (!record || !record.is_active || !verifyDeveloperPassword(password, record.password_hash)) {
      return NextResponse.json(
        { error: "Invalid Developer ID or Password (verified against database)." },
        { status: 401 }
      );
    }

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

    const [updated] = await db
      .update(developerCredentials)
      .set(patch)
      .where(eq(developerCredentials.id, targetId))
      .returning({
        id: developerCredentials.id,
        dev_id: developerCredentials.dev_id,
        display_name: developerCredentials.display_name,
        role: developerCredentials.role,
      });

    const res = NextResponse.json({ ok: true, developer: updated });
    if (updated && updated.id === dev.id) {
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

  if (body.action === "create_developer") {
    const devId = (body.newDevId ?? "").trim();
    const password = body.newPassword ?? "";
    const displayName = (body.displayName ?? "Developer").trim();
    const role = (body.role ?? "DEVELOPER").trim();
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
        display_name: displayName,
        password_hash: hashDeveloperPassword(password),
        role,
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
  }

  if (body.action === "toggle_developer" && body.targetId) {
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
    return NextResponse.json({ ok: true, updated });
  }

  if (body.action === "delete_voucher" && body.targetId) {
    await db.delete(journalLines).where(eq(journalLines.voucher_id, body.targetId));
    const [deleted] = await db
      .delete(vouchers)
      .where(eq(vouchers.id, body.targetId))
      .returning({ id: vouchers.id, voucher_number: vouchers.voucher_number });
    return NextResponse.json({ ok: true, deleted });
  }

  if (body.action === "delete_entity" && body.targetId) {
    const [deleted] = await db
      .delete(entities)
      .where(eq(entities.id, body.targetId))
      .returning({ id: entities.id, name: entities.name });
    return NextResponse.json({ ok: true, deleted });
  }

  if (body.action === "delete_tenant" && body.targetId) {
    if (body.confirmText !== "DELETE") {
      return NextResponse.json({ error: 'Type "DELETE" to confirm tenant removal.' }, { status: 400 });
    }
    const [deleted] = await db
      .delete(tenants)
      .where(eq(tenants.id, body.targetId))
      .returning({ id: tenants.id, name: tenants.name });
    return NextResponse.json({ ok: true, deleted });
  }

  if (body.action === "export_tenant_json") {
    const exportTenantId = body.tenantId;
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
