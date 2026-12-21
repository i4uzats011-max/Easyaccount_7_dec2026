import { Code2 } from "lucide-react";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import {
  computeFinancialStatements,
  getTenantWorkspaceData,
  getUserTenants,
} from "@/lib/accounting";
import { auth } from "@/lib/auth/server";
import { sealLiveVouchersQuery } from "@/lib/realtime";
import { SapErpApp } from "@/components/SapErpApp";

async function AuthenticatedWorkspace({
  searchParams,
}: {
  searchParams: Promise<{ code?: string; state?: string }>;
}) {
  await connection();
  const sp = await searchParams;
  if (sp.code && sp.state?.startsWith("byos_google_drive:")) {
    redirect(
      `/api/byos/callback/google_drive?code=${encodeURIComponent(sp.code)}&state=${encodeURIComponent(sp.state)}`
    );
  }
  const { data: session } = await auth.getSession();

  if (!session?.user) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-2xl w-full rounded-2xl border border-slate-800 bg-slate-900/90 p-8 shadow-2xl space-y-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
            SAP FI/CO Enterprise Cloud • Powered by Neon
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-white">
            FinLedger SAP — Multi-Company Accounting & Compliance
          </h1>
          <p className="text-sm text-slate-300 leading-relaxed">
            Enterprise double-entry accounting for multi-branch groups and CA firms. Create isolated
            organizations, unlimited GST &amp; Non-GST companies, link customer Google Drive /
            OneDrive / Dropbox BYOS vaults, verify GSTINs, and track TDS &amp; EPF/ESI payroll in
            real time.
          </p>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
            {[
              "Lakebase Postgres (ACID)",
              "Neon Auth (Better Auth)",
              "Neon Realtime Live SQL",
              "Neon Functions (Ledger)",
              "Neon Object Storage (S3)",
              "Neon AI Gateway + GSTIN",
            ].map((badge) => (
              <div
                key={badge}
                className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-emerald-300 font-medium"
              >
                {badge}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-3 pt-2">
            <Link
              href="/auth/sign-in"
              className="rounded-lg bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400"
            >
              Sign In
            </Link>
            <Link
              href="/auth/sign-up"
              className="rounded-lg border border-slate-700 bg-slate-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-700"
            >
              Create Account
            </Link>
            <Link
              href="/developer"
              className="inline-flex items-center gap-2 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-4 py-2.5 text-sm font-semibold text-indigo-300 hover:bg-indigo-500/25"
              title="Open PostgreSQL Developer Login"
            >
              <Code2 className="h-4 w-4" /> Developer Login
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const user = session.user;
  const tenantList = await getUserTenants(user.id, user.email);
  const activeTenant = tenantList[0] ?? null;

  let workspace = null;
  let financials = null;
  let sealedQuery = null;

  if (activeTenant) {
    const [ws, fin, sealed] = await Promise.all([
      getTenantWorkspaceData(activeTenant.id),
      computeFinancialStatements(activeTenant.id, null),
      sealLiveVouchersQuery(activeTenant.id),
    ]);
    workspace = ws;
    financials = fin;
    sealedQuery = sealed;
  }

  return (
    <SapErpApp
      initialData={{
        user: { id: user.id, email: user.email, name: user.name },
        tenants: tenantList,
        activeTenant,
        access: activeTenant
          ? {
              role: "MASTER_ADMIN",
              permissions: {
                entityId: null,
                canCreate: true,
                canPost: true,
                canDelete: true,
                canViewConsolidated: true,
              },
            }
          : undefined,
        workspace,
        financials,
      }}
      initialSealedVouchers={sealedQuery}
    />
  );
}

export default function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string; state?: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-950 text-slate-400 flex items-center justify-center text-sm">
          Loading FinLedger SAP Cloud...
        </div>
      }
    >
      <AuthenticatedWorkspace searchParams={searchParams} />
    </Suspense>
  );
}
