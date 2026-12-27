import { Code2, FileJson, Sparkles } from "lucide-react";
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
import { PublicBoeHomeSection } from "@/components/PublicBoeHomeSection";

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
      <div className="min-h-screen bg-slate-950 text-slate-100 py-10 px-4 sm:px-6">
        <div className="max-w-6xl mx-auto space-y-8">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-6 sm:p-8 shadow-2xl space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
                FinLedger EasyAccount Enterprise Cloud • Public GST &amp; Customs Utilities
              </div>
              <a
                href="#public-utilities"
                className="inline-flex items-center gap-1.5 rounded-full border border-indigo-400/40 bg-indigo-500/20 px-3.5 py-1 text-xs font-bold text-indigo-200 hover:bg-indigo-500/30"
              >
                <FileJson className="h-3.5 w-3.5" /> Free Public Utilities: BOE JSON &amp; TDS Working
              </a>
              <Link
                href="/guide"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/40 bg-emerald-500/20 px-3.5 py-1 text-xs font-bold text-emerald-200 hover:bg-emerald-500/30"
              >
                <Sparkles className="h-3.5 w-3.5" /> 10-Slide PPT ERP Guide ↗
              </Link>
            </div>
            <h1 className="text-3xl font-bold tracking-tight text-white">
              FinLedger SAP — Multi-Company Accounting, BOE &amp; GST Compliance
            </h1>
            <p className="text-sm text-slate-300 leading-relaxed max-w-3xl">
              Enterprise double-entry accounting for multi-branch groups and CA firms. Create isolated
              organizations, unlimited GST &amp; Non-GST companies, link Google Drive / OneDrive / Dropbox
              BYOS vaults, or use our free homepage <strong>Make Your JSON (Bill of Entry → E-Way Bill)</strong> utility without signing in.
            </p>

            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs">
              {[
                "Lakebase Postgres (ACID)",
                "BOE -> E-Way JSON",
                "4-ERP Compliance",
                "Multi-Unit Engine",
                "Object Storage BYOS",
                "Auto Party GSTR-1",
              ].map((badge) => (
                <div
                  key={badge}
                  className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-emerald-300 font-medium text-center"
                >
                  {badge}
                </div>
              ))}
            </div>

            <div className="flex flex-wrap gap-3 pt-1">
              <Link
                href="/auth/sign-in"
                className="rounded-lg bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400"
              >
                Sign In to ERP
              </Link>
              <Link
                href="/auth/sign-up"
                className="rounded-lg border border-slate-700 bg-slate-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-700"
              >
                Create Account
              </Link>
              <Link
                href="/utilities/boe-json"
                className="inline-flex items-center gap-2 rounded-lg border border-indigo-400/50 bg-indigo-500/20 px-4 py-2.5 text-sm font-semibold text-indigo-200 hover:bg-indigo-500/30"
              >
                <FileJson className="h-4 w-4" /> BOE E-Way JSON Tool
              </Link>
              <Link
                href="/utilities/tally-xml"
                className="inline-flex items-center gap-2 rounded-lg border border-violet-400/50 bg-violet-500/20 px-4 py-2.5 text-sm font-semibold text-violet-200 hover:bg-violet-500/30"
              >
                Tally XML + Excel Master
              </Link>
              <Link
                href="/utilities/tds-working"
                className="inline-flex items-center gap-2 rounded-lg border border-emerald-400/50 bg-emerald-500/20 px-4 py-2.5 text-sm font-semibold text-emerald-200 hover:bg-emerald-500/30"
              >
                TDS Working (CSI &amp; FVU)
              </Link>
              <Link
                href="/developer"
                className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/80 px-4 py-2.5 text-sm font-semibold text-slate-300 hover:bg-slate-700"
                title="Open PostgreSQL Developer Login"
              >
                <Code2 className="h-4 w-4" /> Developer Login
              </Link>
            </div>
          </div>

          <PublicBoeHomeSection />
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
