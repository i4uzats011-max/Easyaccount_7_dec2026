import { NextResponse, connection } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { ensureRagSchemaReady, hybridRagRetrieve, indexStatutoryRagCorpus } from "@/lib/hybrid-rag";
import { redisPing } from "@/lib/redis-cache";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const testQuery = (url.searchParams.get("q") || "").trim();
  if (!UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  await ensureRagSchemaReady();
  const [countsRes, redisOk, hits] = await Promise.all([
    db.execute(sql`
      SELECT COUNT(*)::int AS total_chunks,
             COUNT(*) FILTER (WHERE embedding IS NOT NULL)::int AS embedded_chunks
      FROM rag_knowledge_chunks
      WHERE tenant_id IS NULL OR tenant_id = ${tenantId}::uuid
    `),
    redisPing(),
    testQuery.length >= 2 ? hybridRagRetrieve({ tenantId, query: testQuery, topK: 5 }) : Promise.resolve([]),
  ]);
  const c = (countsRes.rows?.[0] ?? {}) as { total_chunks?: number; embedded_chunks?: number };
  return NextResponse.json({
    ok: true,
    redisActive: redisOk,
    totalChunks: Number(c.total_chunks || 0),
    embeddedChunks: Number(c.embedded_chunks || 0),
    hits,
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as { tenantId?: string; embed?: boolean };
  if (!body.tenantId || !UUID_RE.test(body.tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access || access.role !== "MASTER_ADMIN") {
    return NextResponse.json({ error: "Forbidden: Master Admin required to re-index RAG corpus." }, { status: 403 });
  }

  const res = await indexStatutoryRagCorpus({ embed: body.embed !== false });
  return NextResponse.json({ ok: true, ...res });
}
