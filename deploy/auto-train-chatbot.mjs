#!/usr/bin/env node
/**
 * Nightly Isolated Business Chatbot ML Auto-Trainer (myaccount_erp ONLY).
 * Reads live tenant business metrics read-only and updates `chatbot_business_ml:<tenantId>`
 * inside `ml_model_registry` with SHA-256 anti-overtrain dedup.
 * Preserves all user-taught `qaCorrections` and NEVER touches accounting vouchers or port 3000 (eta-usi).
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
  if (request === "server-only") return "server-only-stub";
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

async function main() {
  const { db, pool, tenants } = req(path.join(workspaceRoot, "src/db/index.ts"));
  const { trainBusinessChatbotModel } = req(
    path.join(workspaceRoot, "src/lib/chatbot-trainer.ts")
  );
  const force = process.argv.includes("--force");

  try {
    const tenantList = await db.select({ id: tenants.id, name: tenants.name }).from(tenants);
    if (tenantList.length === 0) {
      console.log("CHATBOT_AUTOTRAIN_SKIP: no tenants found");
      return;
    }

    const summary = [];
    for (const t of tenantList) {
      const res = await trainBusinessChatbotModel({
        tenantId: t.id,
        entityId: null,
        force,
      });
      summary.push({
        tenantId: t.id,
        status: res.skippedNoChange ? "SKIPPED_NO_CHANGE" : "UPDATED",
        version: res.state.version,
        samplesIndexed: res.state.samplesIndexed,
        accuracyScore: res.state.accuracyScore,
        qaCorrections: res.state.qaCorrections.length,
        fingerprint: res.state.dataFingerprint,
      });
    }
    console.log(
      JSON.stringify({
        ok: true,
        ranAt: new Date().toISOString(),
        tenantsProcessed: summary.length,
        results: summary,
      })
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("CHATBOT_AUTOTRAIN_FAIL:", err);
  process.exit(1);
});
