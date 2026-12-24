#!/usr/bin/env node
/**
 * Pre-Build Knowledge & 50-Cycle Design Gatekeeper.
 * Blocks `npm run build` with non-zero exit if ANY imported Knowledge Pillar (SAP/Busy/Tally/Zoho/14 Domains),
 * Purchase Stock Item / Multi-Unit / Inline Focus Design rule, Edge Case, or User Directive fails.
 */
import fs from "node:fs";
import Module from "node:module";
import path from "node:path";

const workspaceRoot = process.cwd();
const req = Module.createRequire(path.join(workspaceRoot, "package.json"));
const ts = req("typescript");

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
  return origResolve.call(this, request, parent, isMain, options);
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

const { evaluateKnowledgeAndDesignGate } = req(
  path.join(workspaceRoot, "src/lib/knowledge-design-gate.ts")
);

const report = evaluateKnowledgeAndDesignGate(workspaceRoot);
console.log(
  `\n=== KNOWLEDGE & ARCHITECTURE PRE-BUILD DESIGN GATE (${report.cyclesExecuted}/${report.minRequiredCycles} Cycles) ===`
);
console.log(
  `Domains Passed: ${report.domainsPassed}/${report.domainsTotal} | Design & Logic Cycles Passed: ${report.passCount}/${report.totalChecks} (${report.scorePct}%)`
);

const failed = report.checks.filter((c) => c.status === "FAIL");
if (failed.length > 0) {
  console.error("\nBUILD BLOCKED — FAILED DESIGN GATE CYCLES:");
  for (const f of failed) {
    console.error(`  [Cycle #${f.cycleNo}] ${f.code} (${f.targetFile}): ${f.title} — ${f.detail}`);
  }
  process.exit(1);
}

console.log("DESIGN GATE PASSED 100% — APPROVED FOR PRODUCTION BUILD.\n");
