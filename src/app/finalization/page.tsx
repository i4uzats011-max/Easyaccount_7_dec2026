import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, entities, tenants } from "@/db";
import { ensureTenantAccess, getUserTenants } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { FinalizationWorkspaceClient } from "@/components/FinalizationWorkspaceClient";

function getIstFyStartYear(): number {
  const fyNow = new Date(Date.now() + 330 * 60_000);
  return fyNow.getUTCMonth() >= 3 ? fyNow.getUTCFullYear() : fyNow.getUTCFullYear() - 1;
}

async function FinalizationLoader({
  searchParams,
}: {
  searchParams: Promise<{ tenantId?: string; entityId?: string; from?: string; to?: string }>;
}) {
  await connection();
  const user = await requireSessionUser();
  if (!user) redirect("/auth/sign-in");

  const sp = await searchParams;
  const userTenants = await getUserTenants(user.id, user.email);
  const candidateTenantId = sp.tenantId || userTenants[0]?.id;
  if (!candidateTenantId) redirect("/");

  const access = await ensureTenantAccess(candidateTenantId, user.id, user.email);
  if (!access) redirect("/");

  const [tenantRow] = await db.select().from(tenants).where(eq(tenants.id, candidateTenantId)).limit(1);
  const allEntRows = await db.select().from(entities).where(eq(entities.tenant_id, candidateTenantId));
  const branchEntityId = access.permissions.entityId;
  const entRows = branchEntityId ? allEntRows.filter((e) => e.id === branchEntityId) : allEntRows;

  const fyStartYr = getIstFyStartYear();
  const defFrom = `${fyStartYr}-04-01`;
  const defTo = `${fyStartYr + 1}-03-31`;

  return (
    <FinalizationWorkspaceClient
      tenantId={candidateTenantId}
      tenantName={tenantRow?.name || userTenants[0]?.name || "ERP"}
      entities={entRows.map((e) => ({
        id: e.id,
        company_code: e.company_code,
        name: e.name,
        gstin: e.gstin,
      }))}
      initialEntityId={branchEntityId || sp.entityId || "ALL"}
      initialFrom={sp.from || defFrom}
      initialTo={sp.to || defTo}
    />
  );
}

export default function FinalizationPage(props: {
  searchParams: Promise<{ tenantId?: string; entityId?: string; from?: string; to?: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-100 flex items-center justify-center text-sm font-semibold text-slate-600">
          Loading Balance Sheet Finalization &amp; Notes Studio...
        </div>
      }
    >
      <FinalizationLoader searchParams={props.searchParams} />
    </Suspense>
  );
}
