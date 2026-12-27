"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, CloudUpload, Database, FolderOpen, Loader2, RefreshCw, Server, XCircle } from "lucide-react";
import type { Entity } from "@/db/schema";
import type { EntityRoleType } from "./CorporateHierarchyPanel";

export interface XmlImportJobRow {
  id: string;
  tenant_id: string;
  entity_id: string | null;
  target_mode: string;
  entity_role: string;
  parent_entity_id: string | null;
  source_file_name: string;
  file_size_bytes: number;
  status: string;
  phase: string;
  progress_pct: number;
  masters_count: number;
  vouchers_total: number;
  vouchers_processed: number;
  imbalanced_count: number;
  error_message: string;
  created_at: string;
  updated_at: string;
}

export interface ServerXmlFileInfo {
  fileName: string;
  sizeBytes: number;
  sizeMb: string;
}

async function safeParseJsonResponse(res: Response): Promise<{ ok: boolean; json: Record<string, unknown>; rawText: string }> {
  const rawText = await res.text();
  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    return { ok: res.ok, json: parsed, rawText };
  } catch {
    const cleanHint = rawText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 180);
    return {
      ok: false,
      json: {
        error:
          res.status === 413
            ? "HTTP 413: File exceeds proxy upload limit. Retry or pick the file directly from Server XML (/xml)."
            : res.status === 504 || res.status === 502
              ? `HTTP ${res.status}: Gateway timeout while uploading large XML. Use Server XML (/xml) + Background Queue.`
              : `HTTP ${res.status}: Server returned non-JSON response (${cleanHint || "check server logs"})`,
      },
      rawText,
    };
  }
}

function formatPhaseLabel(phase: string): string {
  switch (phase) {
    case "COPYING_TO_SERVER":
      return "Copying to Server";
    case "PHASE_1_MASTERS":
      return "Phase 1: Creating Masters";
    case "PHASE_2_TRANSACTIONS":
      return "Phase 2: Importing Vouchers";
    case "FINALIZING":
      return "Finalizing Profile & Godowns";
    case "COMPLETED":
      return "Completed";
    case "FAILED":
      return "Failed";
    default:
      return phase || "Queued";
  }
}

export function BulkXmlImportCard({
  tenantId,
  entities,
  currentEntityId,
  onReloadWorkspace,
  onNotify,
  onError,
}: {
  tenantId: string;
  entities: Entity[];
  currentEntityId?: string;
  onReloadWorkspace: () => Promise<void> | void;
  onNotify: (msg: string) => void;
  onError: (msg: string | null) => void;
}) {
  const [sourceMode, setSourceMode] = useState<"upload" | "server">("upload");
  const [xmlFile, setXmlFile] = useState<File | null>(null);
  const [serverFiles, setServerFiles] = useState<ServerXmlFileInfo[]>([]);
  const [selectedServerFile, setSelectedServerFile] = useState<string>("");
  const [targetEntityId, setTargetEntityId] = useState<string>("__AUTO_CREATE__");
  const [entityRole, setEntityRole] = useState<EntityRoleType>("SUBSIDIARY");
  const [parentEntityId, setParentEntityId] = useState<string>("");
  const [codeOverride, setCodeOverride] = useState<string>("");
  const [nameOverride, setNameOverride] = useState<string>("");
  const [mergeGodowns, setMergeGodowns] = useState(true);
  const [syncProfile, setSyncProfile] = useState(true);
  const [runInBackground, setRunInBackground] = useState(true);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<Record<string, unknown> | null>(null);
  const [jobs, setJobs] = useState<XmlImportJobRow[]>([]);

  const loadJobsAndServerFiles = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/accounting/xml-import?tenantId=${encodeURIComponent(tenantId)}&listServerFiles=true`,
        { cache: "no-store" }
      );
      const { ok, json } = await safeParseJsonResponse(res);
      if (!ok) return;
      if (Array.isArray(json.jobs)) setJobs(json.jobs as XmlImportJobRow[]);
      if (Array.isArray(json.serverFiles)) setServerFiles(json.serverFiles as ServerXmlFileInfo[]);
    } catch {
      // Ignore transient poll errors
    }
  }, [tenantId]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/accounting/xml-import?tenantId=${encodeURIComponent(tenantId)}&listServerFiles=true`, {
      cache: "no-store",
    })
      .then((res) => safeParseJsonResponse(res))
      .then(({ ok, json }) => {
        if (cancelled || !ok) return;
        if (Array.isArray(json.jobs)) setJobs(json.jobs as XmlImportJobRow[]);
        if (Array.isArray(json.serverFiles)) setServerFiles(json.serverFiles as ServerXmlFileInfo[]);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tenantId]);

  const hasActiveJobs = jobs.some((j) => j.status === "QUEUED" || j.status === "RUNNING");

  useEffect(() => {
    if (!hasActiveJobs) return;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const prevActive = jobs.filter((j) => j.status === "QUEUED" || j.status === "RUNNING").length;
          const res = await fetch(
            `/api/accounting/xml-import?tenantId=${encodeURIComponent(tenantId)}&listServerFiles=true`,
            { cache: "no-store" }
          );
          const { ok, json } = await safeParseJsonResponse(res);
          if (!ok || !Array.isArray(json.jobs)) return;
          const nextJobs = json.jobs as XmlImportJobRow[];
          setJobs(nextJobs);
          const nextActive = nextJobs.filter((j) => j.status === "QUEUED" || j.status === "RUNNING").length;
          if (nextActive < prevActive) {
            await onReloadWorkspace();
          }
        } catch {
          // ignore transient polling failure; next interval retries
        }
      })();
    }, 2500);
    return () => clearInterval(timer);
  }, [hasActiveJobs, jobs, tenantId, onReloadWorkspace]);

  const hasSelectedSource = sourceMode === "upload" ? Boolean(xmlFile) : Boolean(selectedServerFile);

  const exportEntityId =
    targetEntityId && targetEntityId !== "__AUTO_CREATE__" ? targetEntityId : currentEntityId || "";

  async function runXmlAction(mode: "dry_run" | "import") {
    if (!hasSelectedSource) return;
    const isAutoCreate = targetEntityId === "__AUTO_CREATE__";
    setBusy(true);
    onError(null);
    try {
      const fd = new FormData();
      fd.set("tenantId", tenantId);
      fd.set("entityId", isAutoCreate ? "__AUTO_CREATE__" : targetEntityId);
      fd.set("autoCreateEntity", String(isAutoCreate));
      fd.set("entityRole", entityRole);
      if (parentEntityId && entityRole !== "PARENT_HOLDING" && entityRole !== "STANDALONE") {
        fd.set("parentEntityId", parentEntityId);
      }
      if (isAutoCreate && codeOverride.trim()) fd.set("companyCodeOverride", codeOverride.trim());
      if (isAutoCreate && nameOverride.trim()) fd.set("companyNameOverride", nameOverride.trim());
      fd.set("mode", mode);
      fd.set("mergeGodownsToOne", String(mergeGodowns));
      fd.set("syncProfileFromXml", String(syncProfile));
      fd.set("runInBackground", String(mode === "import" && runInBackground));

      if (sourceMode === "upload" && xmlFile) {
        fd.set("file", xmlFile);
      } else if (sourceMode === "server" && selectedServerFile) {
        fd.set("serverXmlFile", selectedServerFile);
      }

      const res = await fetch("/api/accounting/xml-import", { method: "POST", body: fd });
      const { ok, json } = await safeParseJsonResponse(res);
      if (!ok) throw new Error(String(json.error || "XML import failed"));

      if (json.background) {
        onNotify(
          String(
            json.message ||
              "Copied XML to server & queued Phase 1 (Masters) → Phase 2 (Vouchers) in background!"
          )
        );
        await loadJobsAndServerFiles();
        return;
      }

      setSummary((json.summary as Record<string, unknown>) ?? json);
      const sum = (json.summary as Record<string, unknown>) || {};
      const created = json.createdEntity as { id?: string; name?: string; entity_role?: string } | null;
      if (mode === "dry_run") {
        onNotify(
          `XML Dry-Run Verified: ${String(sum.companyName ?? "Company")} • ${String(sum.vouchersTotalCount ?? 0)} vouchers • ${String(sum.imbalancedVouchersCount ?? 0)} imbalanced ✓`
        );
      } else {
        onNotify(
          created?.name
            ? `Auto-Created ${created.name} (${created.entity_role}) & Imported ${String(sum.vouchersTotalCount ?? 0)} vouchers! ✓`
            : `XML Imported to PostgreSQL: ${String(sum.vouchersTotalCount ?? 0)} vouchers processed! ✓`
        );
        if (created?.id) setTargetEntityId(created.id);
        await onReloadWorkspace();
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "XML import error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div id="bulk-xml-import-card" className="bg-white border border-indigo-200 rounded-xl p-5 shadow-sm space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900">
            Option B — Create / Import Company from Tally XML (2-Phase Background Queue)
          </h3>
          <p className="text-xs text-slate-600 mt-0.5">
            Copies XML directly onto VPS disk first, then runs <strong>Phase 1: Create All Masters</strong> →{" "}
            <strong>Phase 2: Import All Transactions</strong> in the background so you can keep working or even close the browser.
          </p>
        </div>
        <a
          href={`/api/accounting/xml-export?tenantId=${encodeURIComponent(tenantId)}${
            exportEntityId ? `&entityId=${encodeURIComponent(exportEntityId)}` : ""
          }&includeMasters=true`}
          className="rounded-lg bg-indigo-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-800 shrink-0"
        >
          Download Complete Tally XML
        </a>
      </div>

      {/* Clear inline guide explaining Target Company vs Standalone vs Subsidiary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 rounded-lg border border-indigo-100 bg-indigo-50/50 p-2.5 text-[11px] text-slate-700">
        <div>
          <strong className="text-indigo-900">Target Company:</strong> Pick <em>No Target (Auto-Create New)</em> to create a brand-new company straight from the XML, or pick an existing company to merge/sync data into it.
        </div>
        <div>
          <strong className="text-indigo-900">Standalone vs Subsidiary:</strong> <em>Standalone</em> has no parent holding link. <em>Subsidiary</em> keeps its own GST/PAN/books while linking under a Parent Holding for consolidated reports.
        </div>
        <div>
          <strong className="text-indigo-900">Dual-Name Rule (#1):</strong> EasyAccount strips special characters (<code>_ @ -</code>) from display item names while preserving the exact verbatim Tally name for zero-error XML re-exports.
        </div>
      </div>

      {/* Source switcher: Computer upload vs Pre-uploaded VPS /xml folder */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          onClick={() => setSourceMode("upload")}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-semibold transition ${
            sourceMode === "upload"
              ? "border-[#4c3cce] bg-[#4c3cce] text-white"
              : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          <CloudUpload className="w-3.5 h-3.5" />
          Upload File from Computer
        </button>
        <button
          type="button"
          onClick={() => {
            setSourceMode("server");
            void loadJobsAndServerFiles();
          }}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-semibold transition ${
            sourceMode === "server"
              ? "border-emerald-700 bg-emerald-700 text-white"
              : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          <Server className="w-3.5 h-3.5" />
          Pick from VPS Server XML Folder ({serverFiles.length})
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end text-xs border-t border-slate-100 pt-3">
        <div>
          <label className="block font-semibold text-slate-700 mb-1">1. Target Company</label>
          <select
            value={targetEntityId}
            onChange={(e) => setTargetEntityId(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-semibold bg-white"
          >
            <option value="__AUTO_CREATE__">No Target — Auto-Create New from XML</option>
            {entities.map((ent) => (
              <option key={ent.id} value={ent.id}>
                {ent.company_code} — {ent.name} ({ent.entity_role})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block font-semibold text-slate-700 mb-1">2. Company Role</label>
          <select
            value={entityRole}
            onChange={(e) => setEntityRole(e.target.value as EntityRoleType)}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-semibold bg-white"
          >
            <option value="PARENT_HOLDING">Main Holding Company</option>
            <option value="SUBSIDIARY">Subsidiary Company</option>
            <option value="MAIN_BRANCH">Main Branch</option>
            <option value="BRANCH">Branch</option>
            <option value="STANDALONE">Standalone (Independent)</option>
          </select>
        </div>

        <div>
          <label className="block font-semibold text-slate-700 mb-1">3. Parent Company (if Subsidiary/Branch)</label>
          <select
            value={parentEntityId}
            onChange={(e) => setParentEntityId(e.target.value)}
            disabled={entityRole === "PARENT_HOLDING" || entityRole === "STANDALONE"}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-semibold bg-white disabled:opacity-50"
          >
            <option value="">— No Parent / Top-Level —</option>
            {entities.map((ent) => (
              <option key={ent.id} value={ent.id}>
                [{ent.company_code}] {ent.name} ({ent.entity_role})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block font-semibold text-slate-700 mb-1">
            4. {sourceMode === "upload" ? "Select Tally XML / .xml.gz" : "Select Server XML File"}
          </label>
          {sourceMode === "upload" ? (
            <input
              type="file"
              accept=".xml,.gz"
              onChange={(e) => setXmlFile(e.target.files?.[0] ?? null)}
              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 bg-slate-50"
            />
          ) : (
            <select
              value={selectedServerFile}
              onChange={(e) => setSelectedServerFile(e.target.value)}
              className="w-full rounded-lg border border-emerald-300 bg-emerald-50/40 px-2.5 py-2 font-semibold"
            >
              <option value="">— Choose from VPS /xml ({serverFiles.length}) —</option>
              {serverFiles.map((f) => (
                <option key={f.fileName} value={f.fileName}>
                  {f.fileName} ({f.sizeMb} MB)
                </option>
              ))}
            </select>
          )}
        </div>

        {targetEntityId === "__AUTO_CREATE__" && (
          <>
            <input
              value={codeOverride}
              onChange={(e) => setCodeOverride(e.target.value.toUpperCase())}
              placeholder="Optional Code (e.g. ACE)"
              className="rounded-lg border border-indigo-300 bg-indigo-50/40 px-2.5 py-2 font-mono uppercase"
            />
            <input
              value={nameOverride}
              onChange={(e) => setNameOverride(e.target.value)}
              placeholder="Optional Company Name Override (blank = read from XML)"
              className="sm:col-span-3 rounded-lg border border-indigo-300 bg-indigo-50/40 px-2.5 py-2"
            />
          </>
        )}

        <label className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-semibold text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={mergeGodowns}
            onChange={(e) => setMergeGodowns(e.target.checked)}
          />
          Merge all godowns to 1
        </label>
        <label className="inline-flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/40 px-3 py-2 font-semibold text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={syncProfile}
            onChange={(e) => setSyncProfile(e.target.checked)}
          />
          Sync Profile (GSTIN/PAN/Name)
        </label>
        <label className="sm:col-span-2 inline-flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-2 font-semibold text-emerald-900 cursor-pointer">
          <input
            type="checkbox"
            checked={runInBackground}
            onChange={(e) => setRunInBackground(e.target.checked)}
          />
          Copy to Server &amp; Run in Background (Phase 1 Masters → Phase 2 Vouchers)
        </label>
      </div>

      <div className="flex flex-wrap gap-2 text-xs">
        <button
          type="button"
          disabled={busy || !hasSelectedSource}
          onClick={() => void runXmlAction("dry_run")}
          className="rounded-lg border border-[#4c3cce] text-[#4c3cce] bg-indigo-50 hover:bg-indigo-100 px-4 py-2 font-semibold disabled:opacity-50"
        >
          {busy ? "Working..." : "1. Verify XML (Dry Run)"}
        </button>
        <button
          type="button"
          disabled={busy || !hasSelectedSource}
          onClick={() => void runXmlAction("import")}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] text-white hover:bg-[#3f31b8] px-4 py-2 font-semibold disabled:opacity-50"
        >
          <Database className="w-3.5 h-3.5" />
          {busy
            ? "Uploading / Queuing..."
            : runInBackground
              ? "2. Start 2-Phase Background Import"
              : "2. Import Now"}
        </button>
        {sourceMode === "server" && serverFiles.length > 0 && (
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              const targetParent = parentEntityId || currentEntityId || "";
              const subsidiaryFiles = serverFiles.filter(
                (f) => f.fileName.toLowerCase() !== "transactions.xml"
              );
              if (subsidiaryFiles.length === 0) return;
              setBusy(true);
              onError(null);
              try {
                let queued = 0;
                for (const sf of subsidiaryFiles) {
                  const fd = new FormData();
                  fd.set("tenantId", tenantId);
                  fd.set("entityId", "__AUTO_CREATE__");
                  fd.set("autoCreateEntity", "true");
                  fd.set("entityRole", "SUBSIDIARY");
                  if (targetParent) fd.set("parentEntityId", targetParent);
                  fd.set("mode", "import");
                  fd.set("mergeGodownsToOne", String(mergeGodowns));
                  fd.set("syncProfileFromXml", String(syncProfile));
                  fd.set("runInBackground", "true");
                  fd.set("serverXmlFile", sf.fileName);
                  const res = await fetch("/api/accounting/xml-import", { method: "POST", body: fd });
                  const { ok, json } = await safeParseJsonResponse(res);
                  if (!ok) throw new Error(`${sf.fileName}: ${String(json.error || "Queue failed")}`);
                  queued++;
                }
                onNotify(
                  `Queued ${queued} company XML file(s) into the background import queue.`
                );
                await loadJobsAndServerFiles();
              } catch (err) {
                onError(err instanceof Error ? err.message : "Batch queue failed");
              } finally {
                setBusy(false);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 text-white hover:bg-emerald-800 px-4 py-2 font-semibold disabled:opacity-50"
          >
            <Server className="w-3.5 h-3.5" />
            Queue All {serverFiles.filter((f) => f.fileName.toLowerCase() !== "transactions.xml").length} XML Files (Background)
          </button>
        )}
        <button
          type="button"
          disabled={busy || !exportEntityId}
          onClick={async () => {
            if (!exportEntityId) return;
            setBusy(true);
            onError(null);
            try {
              const res = await fetch("/api/accounting/godowns", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  kind: "MERGE_GODOWNS",
                  tenantId,
                  entityId: exportEntityId,
                  name: "Main Location",
                }),
              });
              const { ok, json } = await safeParseJsonResponse(res);
              if (!ok) throw new Error(String(json.error || "Godown merge failed"));
              onNotify(`Merged ${String(json.mergedRemovedCount ?? 0)} godown(s) cleanly into single "Main Location".`);
              await onReloadWorkspace();
            } catch (err) {
              onError(err instanceof Error ? err.message : "Merge error");
            } finally {
              setBusy(false);
            }
          }}
          className="rounded-lg border border-teal-600 bg-teal-50 px-3.5 py-2 font-semibold text-teal-800 hover:bg-teal-100 disabled:opacity-50"
        >
          Merge Godowns to &quot;Main Location&quot;
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            onError(null);
            try {
              const res = await fetch("/api/accounting/inventory", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  action: "merge_underscore_items",
                  tenantId,
                  ...(exportEntityId ? { entityId: exportEntityId } : {}),
                }),
              });
              const { ok, json } = await safeParseJsonResponse(res);
              if (!ok) throw new Error(String(json.error || "Item clean failed"));
              setSummary(json);
              onNotify(
                `Cleaned underscore item names (${String(json.itemsUpdated ?? json.itemsRemoved ?? 0)} updated, originals preserved in tally_original_name ✓)`
              );
              await onReloadWorkspace();
            } catch (err) {
              onError(err instanceof Error ? err.message : "Item clean error");
            } finally {
              setBusy(false);
            }
          }}
          className="rounded-lg border border-purple-600 bg-purple-50 px-3.5 py-2 font-semibold text-purple-900 hover:bg-purple-100 disabled:opacity-50"
        >
          Clean Special Chars (Keep Verbatim Tally Name)
        </button>
      </div>

      {/* Live Background Queue Table */}
      <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
            <FolderOpen className="w-4 h-4 text-indigo-600" />
            Background XML Import Queue ({jobs.length})
            {hasActiveJobs && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                <Loader2 className="w-3 h-3 animate-spin" /> Live Processing
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void loadJobsAndServerFiles()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
          >
            <RefreshCw className="w-3 h-3" /> Refresh
          </button>
        </div>

        {jobs.length === 0 ? (
          <p className="text-[11px] text-slate-500">
            No background XML jobs yet. Select any XML file above and click &quot;2. Start 2-Phase Background Import&quot;.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[11px] text-left">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-1.5 pr-3">File</th>
                  <th className="py-1.5 pr-3">Role</th>
                  <th className="py-1.5 pr-3">Phase</th>
                  <th className="py-1.5 pr-3">Progress</th>
                  <th className="py-1.5 pr-3 text-right">Masters</th>
                  <th className="py-1.5 pr-3 text-right">Vouchers</th>
                  <th className="py-1.5">Status</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-1.5 pr-3 font-semibold text-slate-900">{j.source_file_name}</td>
                    <td className="py-1.5 pr-3 text-slate-600">{j.entity_role}</td>
                    <td className="py-1.5 pr-3 font-medium text-indigo-700">{formatPhaseLabel(j.phase)}</td>
                    <td className="py-1.5 pr-3 min-w-[110px]">
                      <div className="w-full bg-slate-200 rounded-full h-2 overflow-hidden">
                        <div
                          className={`h-2 transition-all ${
                            j.status === "FAILED"
                              ? "bg-rose-500"
                              : j.status === "COMPLETED"
                                ? "bg-emerald-600"
                                : "bg-[#4c3cce]"
                          }`}
                          style={{ width: `${Math.max(2, Math.min(100, j.progress_pct || 0))}%` }}
                        />
                      </div>
                      <span className="text-[10px] text-slate-500">{j.progress_pct || 0}%</span>
                    </td>
                    <td className="py-1.5 pr-3 text-right font-mono">{(j.masters_count || 0).toLocaleString("en-IN")}</td>
                    <td className="py-1.5 pr-3 text-right font-mono">
                      {(j.vouchers_processed || 0).toLocaleString("en-IN")}
                      {j.vouchers_total > 0 ? ` / ${j.vouchers_total.toLocaleString("en-IN")}` : ""}
                    </td>
                    <td className="py-1.5">
                      {j.status === "COMPLETED" ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                          <CheckCircle2 className="w-3 h-3" /> Done
                        </span>
                      ) : j.status === "FAILED" ? (
                        <span
                          title={j.error_message}
                          className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-800"
                        >
                          <XCircle className="w-3 h-3" /> Failed
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-bold text-indigo-800">
                          <Loader2 className="w-3 h-3 animate-spin" /> {j.status}
                        </span>
                      )}
                      {j.error_message && (
                        <div className="text-[10px] text-rose-600 mt-0.5 max-w-[240px] truncate">{j.error_message}</div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {summary && (
        <pre className="rounded-lg bg-slate-900 text-emerald-300 p-3 text-[11px] font-mono overflow-x-auto max-h-48">
          {JSON.stringify(summary, null, 2)}
        </pre>
      )}
    </div>
  );
}
