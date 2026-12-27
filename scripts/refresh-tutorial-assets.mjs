#!/usr/bin/env node
/**
 * Auto-syncs Tutorial Academy metadata (`src/data/tutorial-manifest.json`)
 * directly from live source files so tutorials stay accurate as code evolves.
 *
 * Detects SHA-256 changes per module, counts real API routes, invoice templates,
 * and statutory modules, and NEVER touches real customer/company database data.
 *
 * Usage: npm run refresh:tutorials
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const OUT_FILE = path.join(ROOT, "src", "data", "tutorial-manifest.json");

const MODULE_SOURCES = {
  overview: [
    "src/components/SapErpApp.tsx",
    "src/components/ExecutiveAnalyticsPanel.tsx",
    "src/proxy.ts",
    "src/lib/security-guard.ts",
  ],
  masters: [
    "src/components/CorporateHierarchyPanel.tsx",
    "src/components/EntityGstRegistrationsPanel.tsx",
    "src/components/PanPartyConsolidationPanel.tsx",
    "src/lib/features.ts",
  ],
  vouchers: [
    "src/components/SalesInvoiceStudio.tsx",
    "src/components/MyBillBookInvoiceCanvas.tsx",
    "src/components/InvoiceLivePreview.tsx",
    "src/components/MultiInvoiceBatchQueue.tsx",
    "src/components/PackingListModal.tsx",
    "src/components/EwayBillPopupModal.tsx",
    "src/lib/multi-invoice-parser.ts",
  ],
  reports: [
    "src/components/FinancialsAndRegistersPanel.tsx",
    "src/components/DisplayMoreReportsPanel.tsx",
    "src/components/UniversalReportDrilldownModal.tsx",
    "src/app/api/accounting/reports/route.ts",
  ],
  inventory: [
    "src/components/AltHAnalyticsCharts.tsx",
    "src/components/DisplayReportsInventoryAndAuditViews.tsx",
    "src/app/api/accounting/manufacturing/route.ts",
  ],
  finalization: [
    "src/components/FinalizationWorkspaceClient.tsx",
    "src/components/Schedule3NotesStudio.tsx",
    "src/app/api/accounting/compliance-pack/route.ts",
  ],
  gst: [
    "src/components/GstWorkspacePanel.tsx",
    "src/components/GstReconCockpit.tsx",
    "src/lib/invoice-pdf.ts",
    "src/app/api/gst/lookup/route.ts",
    "src/app/api/gst/reconciliation/route.ts",
  ],
  incometax_tds: [
    "src/components/IncomeTaxWorkspacePanel.tsx",
    "src/components/TdsBehaviorAiCard.tsx",
    "src/components/TdsWorkingPanel.tsx",
    "src/app/api/accounting/fvu/route.ts",
  ],
  epfo_esic_mca: [
    "src/components/PayrollHrPanel.tsx",
    "src/lib/payroll-statutory.ts",
    "src/app/api/accounting/payroll/route.ts",
  ],
  recon_ai: [
    "src/components/BankStatementImportWizard.tsx",
    "src/components/DualAnomalyMonitorPanel.tsx",
    "src/components/RegulatoryNewsPanel.tsx",
    "src/app/api/ml/parse-document/route.ts",
    "src/app/api/accounting/bank-import/route.ts",
  ],
};

function sha256OfFiles(relPaths) {
  const hash = crypto.createHash("sha256");
  const existingFiles = [];
  for (const rel of relPaths) {
    const abs = path.join(ROOT, rel);
    if (fs.existsSync(abs)) {
      const content = fs.readFileSync(abs);
      hash.update(rel);
      hash.update(content);
      existingFiles.push(rel);
    }
  }
  return { hash: hash.digest("hex").slice(0, 12), count: existingFiles.length, files: existingFiles };
}

function countFilesRecursive(dir, suffix) {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += countFilesRecursive(full, suffix);
    else if (entry.name.endsWith(suffix)) total += 1;
  }
  return total;
}

function countInvoiceTemplates() {
  const pdfPath = path.join(ROOT, "src", "lib", "invoice-pdf.ts");
  if (!fs.existsSync(pdfPath)) return 0;
  const src = fs.readFileSync(pdfPath, "utf8");
  const matches = src.match(/\{\s*id:\s*"[^"]+",\s*name:\s*"[^"]+",\s*industry:/g);
  return matches ? matches.length : 0;
}

let prevManifest = { modules: {} };
if (fs.existsSync(OUT_FILE)) {
  try {
    prevManifest = JSON.parse(fs.readFileSync(OUT_FILE, "utf8"));
  } catch {
    prevManifest = { modules: {} };
  }
}

const modules = {};
const changedModules = [];
for (const [modId, relFiles] of Object.entries(MODULE_SOURCES)) {
  const { hash, count } = sha256OfFiles(relFiles);
  const prevHash = prevManifest.modules?.[modId]?.hash;
  const changed = prevHash !== hash;
  if (changed) changedModules.push(modId);
  modules[modId] = {
    hash,
    trackedFiles: count,
    changedSinceLastSync: changed,
    lastSyncedAt: new Date().toISOString().slice(0, 10),
  };
}

const manifest = {
  schemaVersion: "2.0",
  generatedAt: new Date().toISOString(),
  dataMode: "SYNTHETIC_DUMMY_DATA_ONLY",
  liveCodebaseStats: {
    apiRoutes: countFilesRecursive(path.join(ROOT, "src", "app", "api"), "route.ts"),
    uiComponents: countFilesRecursive(path.join(ROOT, "src", "components"), ".tsx"),
    invoiceTemplates: countInvoiceTemplates(),
    appPages: countFilesRecursive(path.join(ROOT, "src", "app"), "page.tsx"),
    securityGuardEnabled: fs.existsSync(path.join(ROOT, "src", "lib", "security-guard.ts")),
    robotsTxtEnabled: fs.existsSync(path.join(ROOT, "src", "app", "robots.ts")),
  },
  changedModules,
  modules,
};

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(OUT_FILE, JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log(
  `[refresh-tutorial-assets] Synced ${Object.keys(modules).length} modules | APIs=${manifest.liveCodebaseStats.apiRoutes} | Templates=${manifest.liveCodebaseStats.invoiceTemplates} | Changed=${changedModules.length}`
);
