"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, CloudUpload, Database, FolderOpen, Loader2, RefreshCw, Server, Sparkles, XCircle } from "lucide-react";
import type { Entity } from "@/db/schema";
import type { BlockedMergePair, SemanticMergeCluster } from "@/lib/item-merge-ml";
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
  const [mergeSimilarItems, setMergeSimilarItems] = useState(false);
  const [runInBackground, setRunInBackground] = useState(true);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<Record<string, unknown> | null>(null);
  const [jobs, setJobs] = useState<XmlImportJobRow[]>([]);
  const [mergeClusters, setMergeClusters] = useState<SemanticMergeCluster[]>([]);
  const [blockedPairs, setBlockedPairs] = useState<BlockedMergePair[]>([]);
  const [mergeStats, setMergeStats] = useState<{
    totalItemsScanned: number;
    clustersFound: number;
    autoEligibleClusters: number;
    duplicateItemsMergeable: number;
    blockedConflictCount: number;
    source: "XML_DRY_RUN" | "DB_PREVIEW";
  } | null>(null);
  const [selectedClusterIds, setSelectedClusterIds] = useState<Record<string, boolean>>({});
  const [showBlockedPairs, setShowBlockedPairs] = useState(false);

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
      fd.set("mergeSimilarItems", String(mergeSimilarItems));
      if (mergeSimilarItems && mergeStats?.source === "XML_DRY_RUN" && mergeClusters.length > 0) {
        const approvedMap: Record<string, string> = {};
        for (const cl of mergeClusters) {
          if (!selectedClusterIds[cl.clusterId] || !cl.autoMergeEligible) continue;
          for (const m of cl.members) {
            if (m.unitBridge.conversionFactorToCanonical !== null && m.unitBridge.conversionFactorToCanonical > 0) {
              approvedMap[m.key] = cl.canonicalKey;
            }
          }
        }
        if (Object.keys(approvedMap).length > 0) {
          fd.set("approvedMergeJson", JSON.stringify(approvedMap));
        }
      }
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
      if (Array.isArray(sum.semanticMergeClusters)) {
        const cls = sum.semanticMergeClusters as SemanticMergeCluster[];
        setMergeClusters(cls);
        const defaultSel: Record<string, boolean> = {};
        for (const c of cls) defaultSel[c.clusterId] = Boolean(c.autoMergeEligible);
        setSelectedClusterIds(defaultSel);
      }
      if (Array.isArray(sum.blockedUnitMismatchPairs)) {
        setBlockedPairs(sum.blockedUnitMismatchPairs as BlockedMergePair[]);
      }
      if (sum.semanticMergeStats && typeof sum.semanticMergeStats === "object") {
        const st = sum.semanticMergeStats as {
          totalItemsScanned?: number;
          clustersFound?: number;
          autoEligibleClusters?: number;
          duplicateItemsMergeable?: number;
          blockedConflictCount?: number;
        };
        setMergeStats({
          totalItemsScanned: Number(st.totalItemsScanned ?? 0),
          clustersFound: Number(st.clustersFound ?? 0),
          autoEligibleClusters: Number(st.autoEligibleClusters ?? 0),
          duplicateItemsMergeable: Number(st.duplicateItemsMergeable ?? 0),
          blockedConflictCount: Number(st.blockedConflictCount ?? 0),
          source: "XML_DRY_RUN",
        });
      }
      const created = json.createdEntity as { id?: string; name?: string; entity_role?: string } | null;
      if (mode === "dry_run") {
        const mlMsg =
          sum.semanticMergeStats && typeof sum.semanticMergeStats === "object"
            ? ` • ${String((sum.semanticMergeStats as Record<string, unknown>).clustersFound ?? 0)} duplicate groups found`
            : "";
        onNotify(
          `XML Dry-Run Verified: ${String(sum.companyName ?? "Company")} • ${String(sum.vouchersTotalCount ?? 0)} vouchers • ${String(sum.imbalancedVouchersCount ?? 0)} imbalanced${mlMsg} ✓`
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

      {/* Default Master-First Merge Parameters Active Strip */}
      <div className="rounded-lg border border-emerald-200 bg-emerald-50/75 px-3 py-2 text-[11px] text-emerald-950">
        <strong>All Master-First Rules ON by Default:</strong>{" "}
        Item Merge (<strong>P1</strong> GST Match → <strong>P2</strong> HSN Match → <strong>P3</strong> Any 1 Unit/Alt-Unit → <strong>P4</strong> Nature &amp; Meaning/Typo) •{" "}
        Ledger Merge (<strong>Same GSTIN</strong> → Deduplicate Spellings; <strong>Same PAN Multi-GSTIN</strong> → State-Tagged Recognizable Names) •{" "}
        All Masters declared, fixed &amp; verified before Transaction import.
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
        <label className="sm:col-span-4 inline-flex flex-wrap items-center gap-2 rounded-lg border border-fuchsia-300 bg-fuchsia-50/60 px-3 py-2 font-semibold text-fuchsia-950 cursor-pointer">
          <input
            type="checkbox"
            checked={mergeSimilarItems}
            onChange={(e) => setMergeSimilarItems(e.target.checked)}
          />
          <Sparkles className="w-3.5 h-3.5 text-fuchsia-700" />
          <span>Merge duplicate / similar stock items &amp; summarize stock (ML)</span>
          <span className="text-[11px] font-normal text-fuchsia-800">
            — Matches spelling/special-char/word-order duplicates ONLY when base units or alternate units match mathematically (exact family or shared alt ratio). Never mixes incompatible units (e.g. DOZ vs KGS without shared alt unit).
          </span>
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
                  action: "preview_semantic_duplicates",
                  tenantId,
                  ...(exportEntityId ? { entityId: exportEntityId } : {}),
                  minConfidence: 82,
                }),
              });
              const { ok, json } = await safeParseJsonResponse(res);
              if (!ok) throw new Error(String(json.error || "Duplicate scan failed"));
              const analysis = (json.analysis || {}) as {
                clusters?: SemanticMergeCluster[];
                blockedPairs?: BlockedMergePair[];
              };
              const st = (json.semanticMergeStats || {}) as {
                totalItemsScanned?: number;
                clustersFound?: number;
                autoEligibleClusters?: number;
                duplicateItemsMergeable?: number;
                blockedConflictCount?: number;
              };
              const cls = Array.isArray(analysis.clusters) ? analysis.clusters : [];
              const blk = Array.isArray(analysis.blockedPairs) ? analysis.blockedPairs : [];
              setMergeClusters(cls);
              setBlockedPairs(blk);
              const defaultSel: Record<string, boolean> = {};
              for (const c of cls) defaultSel[c.clusterId] = Boolean(c.autoMergeEligible);
              setSelectedClusterIds(defaultSel);
              setMergeStats({
                totalItemsScanned: Number(st.totalItemsScanned ?? 0),
                clustersFound: Number(st.clustersFound ?? 0),
                autoEligibleClusters: Number(st.autoEligibleClusters ?? 0),
                duplicateItemsMergeable: Number(st.duplicateItemsMergeable ?? 0),
                blockedConflictCount: Number(st.blockedConflictCount ?? 0),
                source: "DB_PREVIEW",
              });
              onNotify(
                `Read-Only ML Stock Audit: Scanned ${Number(st.totalItemsScanned ?? 0).toLocaleString("en-IN")} items • ${cls.length} duplicate group(s) • ${blk.length} blocked unit/spec conflict(s) (no data modified).`
              );
            } catch (err) {
              onError(err instanceof Error ? err.message : "ML scan error");
            } finally {
              setBusy(false);
            }
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-fuchsia-600 bg-fuchsia-50 px-3.5 py-2 font-semibold text-fuchsia-900 hover:bg-fuchsia-100 disabled:opacity-50"
        >
          <Sparkles className="w-3.5 h-3.5" />
          Scan Existing Stock Duplicates (ML Preview)
        </button>
      </div>

      {/* ML Semantic Duplicate & Unit/Alt-Unit Bridge Review Panel */}
      {mergeStats && (
        <div className="rounded-xl border border-fuchsia-200 bg-fuchsia-50/40 p-3.5 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-bold text-fuchsia-950">
              <Sparkles className="w-4 h-4 text-fuchsia-700" />
              ML Semantic Item Merge Preview
              <span className="rounded-full bg-white border border-fuchsia-200 px-2 py-0.5 text-[10px] font-semibold text-fuchsia-800">
                {mergeStats.source === "DB_PREVIEW" ? "Read-Only DB Audit (No Changes Made)" : "XML Dry-Run Review"}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
              <span className="rounded-full bg-slate-200 text-slate-800 px-2 py-0.5">
                Scanned: {mergeStats.totalItemsScanned.toLocaleString("en-IN")}
              </span>
              <span className="rounded-full bg-emerald-100 text-emerald-900 px-2 py-0.5">
                Exact-Unit Mergeable: {mergeStats.autoEligibleClusters}
              </span>
              <span className="rounded-full bg-indigo-100 text-indigo-900 px-2 py-0.5">
                Duplicate SKUs: {mergeStats.duplicateItemsMergeable}
              </span>
              <span className="rounded-full bg-amber-100 text-amber-900 px-2 py-0.5">
                Blocked Conflicts: {mergeStats.blockedConflictCount}
              </span>
            </div>
          </div>

          {mergeClusters.length === 0 ? (
            <p className="text-[11px] text-slate-600">
              No high-confidence semantic duplicates with compatible units/alt-units found above 82% confidence.
            </p>
          ) : (
            <div className="overflow-x-auto max-h-72 overflow-y-auto rounded-lg border border-fuchsia-200 bg-white">
              <table className="w-full text-[11px] text-left">
                <thead className="sticky top-0 bg-fuchsia-100/90 text-fuchsia-950 z-10">
                  <tr>
                    <th className="py-1.5 px-2 w-8">Use</th>
                    <th className="py-1.5 px-2">Canonical Item</th>
                    <th className="py-1.5 px-2">Matched Duplicate(s)</th>
                    <th className="py-1.5 px-2">Unit / Alt-Unit Check</th>
                    <th className="py-1.5 px-2 text-right">Stock Summary</th>
                    <th className="py-1.5 px-2 text-right">Conf</th>
                  </tr>
                </thead>
                <tbody>
                  {mergeClusters.slice(0, 60).map((cl) => {
                    const checked = Boolean(selectedClusterIds[cl.clusterId]);
                    return (
                      <tr key={cl.clusterId} className="border-t border-fuchsia-100 hover:bg-fuchsia-50/40 align-top">
                        <td className="py-1.5 px-2">
                          <input
                            type="checkbox"
                            disabled={!cl.autoMergeEligible || mergeStats.source === "DB_PREVIEW"}
                            checked={cl.autoMergeEligible ? checked : false}
                            onChange={(e) =>
                              setSelectedClusterIds((prev) => ({
                                ...prev,
                                [cl.clusterId]: e.target.checked,
                              }))
                            }
                            title={
                              cl.autoMergeEligible
                                ? "Include in XML import consolidation"
                                : "Needs fixed conversion ratio between units before summarizing stock"
                            }
                          />
                        </td>
                        <td className="py-1.5 px-2">
                          <div className="font-bold text-slate-900">{cl.canonicalName}</div>
                          <div className="text-[10px] text-slate-500">
                            {cl.canonicalUnit}
                            {cl.combinedExtraUnits.length > 0 ? ` + alt ${cl.combinedExtraUnits.join("/")}` : ""}
                            {cl.canonicalHsn ? ` • HSN ${cl.canonicalHsn}` : ""}
                          </div>
                        </td>
                        <td className="py-1.5 px-2">
                          {cl.members.map((m) => (
                            <div key={m.key} className="text-slate-700">
                              <span className="font-semibold">{m.name}</span>{" "}
                              <span className="text-[10px] text-slate-500">
                                ({m.unit}
                                {m.extraUnits.length > 0 ? `/${m.extraUnits.join(",")}` : ""})
                              </span>
                            </div>
                          ))}
                          <div className="text-[10px] text-slate-500 mt-0.5">{cl.reason}</div>
                        </td>
                        <td className="py-1.5 px-2">
                          <div className="flex flex-col gap-1 items-start">
                            {cl.members.map((m) =>
                              m.unitBridge.compatible && m.unitBridge.conversionFactorToCanonical !== null ? (
                                <span
                                  key={`b-${m.key}`}
                                  className="inline-flex items-center whitespace-nowrap rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-900"
                                >
                                  ✓ {m.unitBridge.label}
                                </span>
                              ) : (
                                <span
                                  key={`b-${m.key}`}
                                  className="inline-flex items-center whitespace-nowrap rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900"
                                >
                                  Alt-Unit Link (No Ratio)
                                </span>
                              )
                            )}
                          </div>
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono text-[10px]">
                          <div className="font-bold text-slate-900">
                            {cl.qtySummaryMode === "EXACT_CONVERTED"
                              ? `${cl.combinedQty.toLocaleString("en-IN")} ${cl.canonicalUnit}`
                              : `Dual-Unit`}
                          </div>
                          {cl.combinedAvgCost > 0 && (
                            <div className="text-slate-500">Avg ₹{cl.combinedAvgCost.toFixed(2)}</div>
                          )}
                        </td>
                        <td className="py-1.5 px-2 text-right font-bold text-fuchsia-900">{cl.confidence}%</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {blockedPairs.length > 0 && (
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => setShowBlockedPairs((v) => !v)}
                className="inline-flex items-center gap-1.5 text-[11px] font-bold text-amber-900 hover:underline"
              >
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                {showBlockedPairs ? "Hide" : "Show"} {blockedPairs.length} Blocked Pair(s) — Kept Separate for Stock Accuracy
              </button>
              {showBlockedPairs && (
                <div className="overflow-x-auto max-h-48 overflow-y-auto rounded-lg border border-amber-200 bg-white">
                  <table className="w-full text-[10px] text-left">
                    <thead className="bg-amber-100 text-amber-950">
                      <tr>
                        <th className="py-1 px-2">Item A</th>
                        <th className="py-1 px-2">Item B</th>
                        <th className="py-1 px-2">Guard</th>
                        <th className="py-1 px-2">Why NOT Merged</th>
                      </tr>
                    </thead>
                    <tbody>
                      {blockedPairs.slice(0, 40).map((bp, i) => (
                        <tr key={`${bp.itemAKey}-${bp.itemBKey}-${i}`} className="border-t border-amber-100">
                          <td className="py-1 px-2 font-semibold">
                            {bp.itemAName} <span className="text-slate-500">({bp.itemAUnit}{bp.itemAAltUnits.length ? `/${bp.itemAAltUnits.join(",")}` : ""})</span>
                          </td>
                          <td className="py-1 px-2 font-semibold">
                            {bp.itemBName} <span className="text-slate-500">({bp.itemBUnit}{bp.itemBAltUnits.length ? `/${bp.itemBAltUnits.join(",")}` : ""})</span>
                          </td>
                          <td className="py-1 px-2 font-bold text-amber-900">{bp.blockCode.replace(/_/g, " ")}</td>
                          <td className="py-1 px-2 text-slate-600">{bp.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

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
