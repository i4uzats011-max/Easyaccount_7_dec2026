import { Code2, FileJson, Sparkles } from "lucide-react";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import {
  computeFinancialStatements,
  ensureTenantAccess,
  getTenantWorkspaceData,
  getUserTenants,
} from "@/lib/accounting";
import { auth } from "@/lib/auth/server";
import { sealLiveVouchersQuery } from "@/lib/realtime";
import { SapErpApp } from "@/components/SapErpApp";
import { PublicBoeHomeSection } from "@/components/PublicBoeHomeSection";
import { ExpressiveVoiceStudioButton } from "@/components/ExpressiveVoiceStudio";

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
                EasyAccount Enterprise Cloud • Public GST &amp; Customs Utilities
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
                <Sparkles className="h-3.5 w-3.5" /> Video PPT Academy (10 Modules • 41 Topics) ↗
              </Link>
            </div>
            <h1 className="text-3xl font-bold tracking-tight text-white">
              EasyAccount Cloud ERP — Multi-Company Accounting, BOE &amp; GST Compliance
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
              <ExpressiveVoiceStudioButton variant="hero" />
            </div>
          </div>

          <div className="rounded-2xl border border-indigo-500/30 bg-gradient-to-r from-[#1c1f2e] via-indigo-950/90 to-slate-900 p-5 sm:p-6 shadow-xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="inline-flex items-center gap-2 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-3 py-0.5 text-[11px] font-mono font-bold text-emerald-300">
                  VIDEO-STYLE ACADEMY • 10 MODULES • 41 TIMESTAMPED TOPICS • SAMPLE DATA
                </div>
                <h2 className="text-xl font-bold text-white">
                  Learn Every ERP Module End-to-End (Jump by Topic Timestamp)
                </h2>
                <p className="text-xs text-slate-300">
                  Interactive cinema timeline with Play/Pause, speed control, optional voice narration, topic-tag search, and synthetic dummy-data workflow tables.
                </p>
              </div>
              <Link
                href="/guide"
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 px-4 py-2.5 text-sm font-extrabold text-slate-950 shrink-0"
              >
                Watch Video Academy →
              </Link>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
              {[
                ["overview", "1. Overview & Rules", "00:00"],
                ["masters", "2. Companies & Masters", "01:16"],
                ["vouchers", "3. Vouchers & AI Import", "02:36"],
                ["reports", "4. Core Reports & Drill", "04:22"],
                ["inventory", "5. Inventory & Matrix", "05:38"],
                ["finalization", "6. BS Finalization", "06:52"],
                ["gst", "7. GST (70 Live APIs)", "08:12"],
                ["incometax_tds", "8. IT, 3CD & TDS", "09:34"],
                ["epfo_esic_mca", "9. EPFO, ESIC & MCA", "10:50"],
                ["recon_ai", "10. Recon, AI & News", "12:06"],
              ].map(([id, label, ts]) => (
                <Link
                  key={id}
                  href={`/guide?module=${encodeURIComponent(id)}`}
                  className="rounded-lg border border-white/10 bg-white/5 hover:bg-indigo-500/25 px-3 py-2 flex items-center justify-between gap-2 text-slate-100 font-medium"
                >
                  <span className="truncate">{label}</span>
                  <span className="font-mono text-[10px] text-emerald-300 shrink-0">{ts}</span>
                </Link>
              ))}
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
  let realAccess: Awaited<ReturnType<typeof ensureTenantAccess>> = null;

  if (activeTenant) {
    realAccess = await ensureTenantAccess(activeTenant.id, user.id, user.email);
    if (realAccess) {
      const branchEntityId = realAccess.permissions.entityId || null;
      const [ws, fin, sealed] = await Promise.all([
        getTenantWorkspaceData(activeTenant.id, branchEntityId, {
          strictBranchOnly: Boolean(branchEntityId),
        }),
        computeFinancialStatements(activeTenant.id, branchEntityId),
        branchEntityId ? Promise.resolve(null) : sealLiveVouchersQuery(activeTenant.id),
      ]);
      workspace = ws;
      financials = fin;
      sealedQuery = sealed;
    }
  }

  return (
    <>
      <SapErpApp
        initialData={{
          user: { id: user.id, email: user.email, name: user.name },
          tenants: tenantList,
          activeTenant: realAccess ? activeTenant : null,
          access: realAccess
            ? {
                role: realAccess.role,
                permissions: realAccess.permissions,
              }
            : undefined,
          workspace,
          financials,
        }}
        initialSealedVouchers={sealedQuery}
      />
      <ExpressiveVoiceStudioButton variant="floating" />
    </>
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
          Loading EasyAccount Cloud ERP...
        </div>
      }
    >
      <AuthenticatedWorkspace searchParams={searchParams} />
    </Suspense>
  );
}
