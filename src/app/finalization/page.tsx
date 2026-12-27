import { connection } from "next/server";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, entities, tenants } from "@/db";
import { ensureTenantAccess, getUserTenants } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { FinalizationWorkspaceClient } from "@/components/FinalizationWorkspaceClient";

export default async function FinalizationPage({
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
  const entRows = await db.select().from(entities).where(eq(entities.tenant_id, candidateTenantId));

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
      initialEntityId={sp.entityId || "ALL"}
      initialFrom={sp.from || "2026-04-01"}
      initialTo={sp.to || "2027-03-31"}
    />
  );
}
