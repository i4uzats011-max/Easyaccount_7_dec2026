#!/usr/bin/env node
/**
 * ABC Main Holding -> Discovered Subsidiary XMLs Setup, Dry-Run Auditor & ML/Machine Training CLI.
 *
 * Modes:
 *   node deploy/abc-group-setup.mjs --dry-run                 (Default: scans /xml/, 0 DB writes, writes xml/_abc_dry_run_report.json)
 *   node deploy/abc-group-setup.mjs --structure-only --owner=<email>  (Creates ABC Holding + Subsidiary shells + Inter-Co & Machinery ledgers only)
 *   node deploy/abc-group-setup.mjs --execute --owner=<email>         (Full live import of all XMLs + 17 ML Models + Dual-Loop Verifier + PyTorch JSONL)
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

// Prefer direct unpooled Neon connection for high-volume bulk XML import CLI
if (process.env.DATABASE_URL_UNPOOLED) {
  process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;
}

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "server-only") return "server-only-stub";
  if (request.startsWith("@/")) {
    const sub = request.slice(2);
    for (const c of [
      path.join(workspaceRoot, "src", sub),
      path.join(workspaceRoot, "src", `${sub}.ts`),
      path.join(workspaceRoot, "src", `${sub}.tsx`),
      path.join(workspaceRoot, "src", sub, "index.ts"),
    ]) {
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

async function main() {
  const argv = process.argv.slice(2);
  const args = new Set(argv);
  const ownerArg = argv.find((a) => a.startsWith("--owner="))?.slice("--owner=".length) || "";
  const startFromArg = argv.find((a) => a.startsWith("--start-from="))?.slice("--start-from=".length) || "";
  const isExecute = args.has("--execute");
  const isTrainOnly = args.has("--train-only");
  const isStructureOnly = args.has("--structure-only");
  const replaceExisting = args.has("--replace");
  const includeOllama = args.has("--ollama");

  const { pool } = req(path.join(workspaceRoot, "src/db/index.ts"));
  // Warm up DNS & PostgreSQL pool against transient ISP DNS blips before heavy imports
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      await pool.query("SELECT 1");
      break;
    } catch (err) {
      if (attempt === 5 || !/ENOTFOUND|ECONNRESET|ETIMEDOUT/.test(String(err?.code || err?.message))) {
        throw err;
      }
      console.log(`[ABC Setup] Transient DB warmup ${err?.code || "error"}, retrying (${attempt}/5)...`);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  const {
    executeAbcGroupLiveImportAndTrain,
    inspectAbcXmlDirectory,
    provisionAbcStructureOnly,
  } = req(path.join(workspaceRoot, "src/lib/abc-group-structure.ts"));

  try {
    if (isStructureOnly) {
      const res = await provisionAbcStructureOnly({ ownerEmail: ownerArg || undefined });
      console.log(
        JSON.stringify(
          {
            ok: true,
            mode: "structure_only",
            tenantId: res.tenant.id,
            tenantName: res.tenant.name,
            holdingEntity: res.holdingEntity.name,
            subsidiariesCreatedOrLinked: res.subsidiaryEntities.map((s) => ({
              code: s.blueprint.code,
              name: s.entity.name,
              gstin: s.entity.gstin,
              pan: s.entity.pan_number,
            })),
          },
          null,
          2
        )
      );
      return;
    }

    if (isExecute || isTrainOnly) {
      const res = await executeAbcGroupLiveImportAndTrain({
        ownerEmail: ownerArg || undefined,
        replaceExisting,
        includeOllamaReview: includeOllama,
        startFromCode: startFromArg || undefined,
        skipXmlImport: isTrainOnly,
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    // Default: Safe Read-Only Dry-Run Verification across all XMLs in /xml/
    const report = await inspectAbcXmlDirectory();
    const outPath = path.join(workspaceRoot, "xml", "_abc_dry_run_report.json");
    if (fs.existsSync(path.join(workspaceRoot, "xml"))) {
      fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
    }

    console.log("\n=== ABC HOLDING -> SUBSIDIARIES XML DRY-RUN REPORT (0 DB WRITES) ===");
    console.log(
      `Files: ${report.filesFound}/${report.filesExpected} | Total Vouchers: ${report.totalVouchers} (Posted: ${report.totalPostedVouchers}) | Items: ${report.totalStockItems} | Ledgers: ${report.totalLedgers} | Imbalanced: ${report.totalImbalancedVouchers}`
    );
    for (const item of report.items) {
      const s = item.summary;
      console.log(
        `  [${item.blueprint.code}] ${item.blueprint.xmlFile} (${item.fileSizeMb} MB) -> ${
          s
            ? `${s.companyName} | GSTIN: ${s.companyGstin || "N/A"} | PAN: ${s.companyPan || "N/A"} | Ledgers: ${s.ledgersCount}${s.synthesizedMasters ? " (Auto-Synth)" : ""} | Items: ${s.stockItemsCount} | Vouchers: ${s.vouchersTotalCount} (Posted: ${s.vouchersPostedCount}) | Imbal: ${s.imbalancedVouchersCount} | Range: ${s.dateRange.minDate}..${s.dateRange.maxDate}`
            : `ERROR: ${item.error}`
        }`
      );
    }
    console.log(`Saved git-ignored dry-run report -> ${outPath}\n`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("ABC group setup failed:", err);
  process.exit(1);
});
