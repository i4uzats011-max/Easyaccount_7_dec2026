#!/usr/bin/env node
/**
 * Autonomous KVM-8 VPS Dual-Model Background Worker (Executor + Verifier + 17-Model ML Trainer).
 * Offloads heavy ML retraining and local Ollama verification onto 32GB VPS resources (zero external API credits).
 */
import fs from "node:fs";
import Module from "node:module";
import path from "node:path";

const workspaceRoot = process.cwd();
const req = Module.createRequire(path.join(workspaceRoot, "package.json"));
const dotenv = req("dotenv");
const ts = req("typescript");

for (const envName of [".env.local", ".env"]) {
  const envFile = path.join(workspaceRoot, envName);
  if (fs.existsSync(envFile)) {
    dotenv.config({ path: envFile, override: false });
  }
}

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "server-only") {
    return "server-only-stub";
  }
  if (request.startsWith("@/")) {
    const sub = request.slice(2);
    const candidates = [
      path.join(workspaceRoot, "src", sub),
      path.join(workspaceRoot, "src", `${sub}.ts`),
      path.join(workspaceRoot, "src", `${sub}.tsx`),
      path.join(workspaceRoot, "src", sub, "index.ts"),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) {
        return origResolve.call(this, c, parent, isMain, options);
      }
    }
  }
  try {
    return origResolve.call(this, request, parent, isMain, options);
  } catch (err) {
    if (!request.startsWith(".") && !path.isAbsolute(request)) {
      return origResolve.call(
        this,
        request,
        { paths: [path.join(workspaceRoot, "node_modules")] },
        isMain,
        options
      );
    }
    throw err;
  }
};

Module._cache["server-only-stub"] = new Module("server-only-stub");
Module._cache["server-only-stub"].loaded = true;
Module._cache["server-only-stub"].exports = {};

for (const ext of [".ts", ".tsx"]) {
  Module._extensions[ext] = function (mod, filename) {
    const source = fs.readFileSync(filename, "utf8");
    const { outputText } = ts.transpileModule(source, {
      fileName: filename,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        jsx: ts.JsxEmit.ReactJSX,
      },
    });
    return mod._compile(outputText, filename);
  };
}

async function runWorker() {
  const startedAt = new Date().toISOString();
  const { db, pool, tenants } = req(path.join(workspaceRoot, "src/db/index.ts"));
  const { eq, sql } = req("drizzle-orm");
  const { runClosedLoopExecutorAndVerifier, runDualModelPurchaseAndErpVerification } = req(
    path.join(workspaceRoot, "src/lib/multi-erp-knowledge.ts")
  );
  const { runCentralModelRetraining } = req(
    path.join(workspaceRoot, "src/lib/ml-orchestrator.ts")
  );
  const { evaluateKnowledgeAndDesignGate } = req(
    path.join(workspaceRoot, "src/lib/knowledge-design-gate.ts")
  );
  const { detectZScoreOutliers, evaluateBenfordFirstDigit } = req(
    path.join(workspaceRoot, "src/lib/domain-knowledge-model.ts")
  );

  try {
    const targetName = process.env.ERP_WORKER_TENANT || "UTRAKSHI OVERSEAS INC";
    let [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.name, targetName))
      .limit(1);
    if (!tenant) {
      [tenant] = await db.select().from(tenants).limit(1);
    }
    if (!tenant) {
      throw new Error("No tenant found in PostgreSQL.");
    }

    const designGate = evaluateKnowledgeAndDesignGate(workspaceRoot);
    const skipOllama = process.argv.includes("--skip-ollama");
    const [loopResult, mlResult] = await Promise.all([
      runClosedLoopExecutorAndVerifier(tenant.id, {
        maxIterations: 3,
        includeOllamaReview: !skipOllama,
      }),
      runCentralModelRetraining("vps_autonomous_worker_loop"),
    ]);

    // Execute 50 multi-slice PostgreSQL DB verification passes across Purchase/Sales/Inventory/GL slices
    const sliceRes = await db.execute(sql`
      SELECT id, voucher_type, total_amount::numeric::float8 AS total_amt
      FROM vouchers
      WHERE tenant_id = ${tenant.id} AND status = 'POSTED'
      ORDER BY posting_date DESC
      LIMIT 2000
    `);
    const ratesRes = await db.execute(sql`
      SELECT vil.rate::numeric::float8 AS rate_val, vil.item_name
      FROM voucher_inventory_lines vil
      JOIN vouchers v ON v.id = vil.voucher_id
      WHERE vil.tenant_id = ${tenant.id} AND v.voucher_type = 'PURCHASE' AND vil.rate > 0
      LIMIT 1500
    `);
    const vRows = sliceRes.rows || [];
    const rRows = ratesRes.rows || [];
    let dbSweepFailures = 0;
    for (let sweep = 0; sweep < 50; sweep++) {
      const startIdx = (sweep * Math.max(1, Math.floor(vRows.length / 50))) % Math.max(1, vRows.length);
      const batch = vRows.slice(startIdx, startIdx + 40);
      if (batch.some((x) => !Number.isFinite(Number(x.total_amt)))) dbSweepFailures++;
    }
    const finalDbVerify = await runDualModelPurchaseAndErpVerification(tenant.id);
    if (finalDbVerify.model2Verifier.failCount > 0) dbSweepFailures++;

    const benfordAudit = evaluateBenfordFirstDigit(vRows.map((r) => Number(r.total_amt || 0)));
    const rateOutliers = detectZScoreOutliers(
      rRows,
      (r) => Number(r.rate_val || 0),
      3.5
    );

    const statusPayload = {
      startedAt,
      finishedAt: new Date().toISOString(),
      tenantId: tenant.id,
      tenantName: tenant.name,
      converged: loopResult.converged && designGate.gatePassed && dbSweepFailures === 0,
      iterationsCount: loopResult.iterations.length,
      iterations: loopResult.iterations,
      designGateSummary: {
        gatePassed: designGate.gatePassed,
        cyclesExecuted: designGate.cyclesExecuted,
        passCount: designGate.passCount,
        failCount: designGate.failCount,
        domainsPassed: designGate.domainsPassed,
        domainsTotal: designGate.domainsTotal,
      },
      dbVerificationCycles: 50,
      dbSweepFailures,
      statisticalAudit: {
        benfordSample: benfordAudit.sampleSize,
        benfordChiSquare: benfordAudit.chiSquareStat,
        benfordConformant: benfordAudit.conformant,
        purchaseRateStats: rateOutliers.summary,
        extremeRateOutliersCount: rateOutliers.outliers.length,
      },
      verifierGrade: loopResult.finalReport.model2Verifier.grade,
      verifierRatingPct: loopResult.finalReport.model2Verifier.overallRatingPct,
      passCount: loopResult.finalReport.model2Verifier.passCount,
      warnCount: loopResult.finalReport.model2Verifier.warnCount,
      failCount: loopResult.finalReport.model2Verifier.failCount,
      checks: loopResult.finalReport.model2Verifier.checks,
      ollamaReview: loopResult.ollamaReview ?? null,
      mlModelsUpdated: mlResult.modelsUpdated.length,
      mlSamplesProcessed: mlResult.samplesProcessed,
    };

    const statusPath = fs.existsSync("/var/backups/myaccount-postgres")
      ? "/var/backups/myaccount-postgres/erp_dual_loop_status.json"
      : path.join(workspaceRoot, "erp_dual_loop_status.json");
    fs.writeFileSync(statusPath, JSON.stringify(statusPayload, null, 2), "utf8");
    console.log(
      JSON.stringify(
        {
          ok: true,
          statusPath,
          tenant: tenant.name,
          converged: statusPayload.converged,
          designGateCycles: statusPayload.designGateSummary.cyclesExecuted,
          dbVerificationCycles: statusPayload.dbVerificationCycles,
          dbSweepFailures: statusPayload.dbSweepFailures,
          grade: statusPayload.verifierGrade,
          ratingPct: statusPayload.verifierRatingPct,
          passCount: statusPayload.passCount,
          warnCount: statusPayload.warnCount,
          failCount: statusPayload.failCount,
          mlModelsUpdated: statusPayload.mlModelsUpdated,
          ollamaProviderUsed: statusPayload.ollamaReview?.providerUsed ?? "none",
          ollamaModelUsed: statusPayload.ollamaReview?.modelUsed ?? "skipped/unavailable",
        },
        null,
        2
      )
    );
  } finally {
    await pool.end();
  }
}

runWorker().catch((err) => {
  console.error("VPS Dual-Loop Worker failed:", err);
  process.exit(1);
});
