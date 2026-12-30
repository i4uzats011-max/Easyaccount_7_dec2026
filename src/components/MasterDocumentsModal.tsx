"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, ExternalLink, FileText, Paperclip, Trash2, Upload, X } from "lucide-react";

export interface MasterDocRow {
  id: string;
  tenant_id: string;
  entity_id: string | null;
  master_kind: "LEDGER" | "PARTY";
  master_id: string;
  doc_label: string;
  file_name: string;
  mime_type: string;
  file_size: number;
  provider: string;
  uploaded_by: string;
  created_at: string;
  url: string;
}

export const MASTER_DOC_PRESET_LABELS = [
  "GST Certificate",
  "PAN Card",
  "Aadhaar Card",
  "Party KYC Form",
  "Cancelled Cheque",
  "MSME / Udyam Certificate",
  "Agreement / Contract",
  "Address Proof",
] as const;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatIst(iso: string): string {
  try {
    return new Date(iso).toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function MasterDocumentsModal(props: {
  tenantId: string;
  entityId?: string | null;
  masterKind: "LEDGER" | "PARTY";
  masterId: string;
  masterName: string;
  onClose: () => void;
  onStatus?: (msg: string) => void;
  onError?: (msg: string) => void;
}) {
  const { tenantId, entityId, masterKind, masterId, masterName, onClose, onStatus, onError } = props;
  const [docs, setDocs] = useState<MasterDocRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [docLabel, setDocLabel] = useState<string>("GST Certificate");
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [localMsg, setLocalMsg] = useState<string | null>(null);
  const [localErr, setLocalErr] = useState<string | null>(null);

  const loadDocs = useCallback(async () => {
    setLoading(true);
    setLocalErr(null);
    try {
      const res = await fetch(
        `/api/accounting/master-docs?tenantId=${encodeURIComponent(tenantId)}&masterKind=${encodeURIComponent(masterKind)}&masterId=${encodeURIComponent(masterId)}`
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Failed to load documents (${res.status})`);
      setDocs(Array.isArray(json.documents) ? json.documents : []);
    } catch (err) {
      const m = err instanceof Error ? err.message : "Could not load documents";
      setLocalErr(m);
    } finally {
      setLoading(false);
    }
  }, [tenantId, masterKind, masterId]);

  useEffect(() => {
    void loadDocs();
  }, [loadDocs]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [onClose]);

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (selectedFiles.length === 0) {
      setLocalErr("Select at least one file (PDF, image, Word, Excel, CSV).");
      return;
    }
    setUploading(true);
    setLocalErr(null);
    setLocalMsg(null);
    try {
      const fd = new FormData();
      fd.append("tenantId", tenantId);
      if (entityId) fd.append("entityId", entityId);
      fd.append("masterKind", masterKind);
      fd.append("masterId", masterId);
      fd.append("docLabel", docLabel.trim() || "KYC Document");
      for (const f of selectedFiles) fd.append("files", f);

      const res = await fetch("/api/accounting/master-docs", {
        method: "POST",
        body: fd,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Upload failed (${res.status})`);
      const addedCount = Array.isArray(json.documents) ? json.documents.length : selectedFiles.length;
      const msg = `Attached ${addedCount} document${addedCount === 1 ? "" : "s"} ("${docLabel.trim() || "Document"}") to ${masterName} ✓`;
      setLocalMsg(msg);
      onStatus?.(msg);
      setSelectedFiles([]);
      await loadDocs();
    } catch (err) {
      const m = err instanceof Error ? err.message : "Upload failed";
      setLocalErr(m);
      onError?.(m);
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(doc: MasterDocRow) {
    setDeletingId(doc.id);
    setLocalErr(null);
    setLocalMsg(null);
    try {
      const res = await fetch(
        `/api/accounting/master-docs?tenantId=${encodeURIComponent(tenantId)}&id=${encodeURIComponent(doc.id)}`,
        { method: "DELETE" }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Remove failed (${res.status})`);
      const msg = `Removed "${doc.doc_label}" (${doc.file_name}) ✓`;
      setLocalMsg(msg);
      onStatus?.(msg);
      setDocs((prev) => prev.filter((x) => x.id !== doc.id));
    } catch (err) {
      const m = err instanceof Error ? err.message : "Remove failed";
      setLocalErr(m);
      onError?.(m);
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="bg-gradient-to-r from-[#4c3cce] to-indigo-700 px-5 py-3.5 text-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Paperclip className="h-5 w-5 shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-extrabold truncate">
                {masterKind === "LEDGER" ? "Ledger" : "Party"} Document Vault — {masterName}
              </div>
              <div className="text-[11px] text-indigo-100">
                Attach unlimited KYC, GST Certificate, PAN, Aadhaar &amp; Agreements (Stored securely on VPS + Metadata in PostgreSQL)
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-white/15 hover:bg-white/25 p-1.5"
            title="Close (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto">
          <form onSubmit={(e) => void handleUpload(e)} className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3.5 space-y-3">
            <div className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-950">
              Add / Attach New Document(s)
            </div>
            <div className="flex flex-wrap gap-1.5">
              {MASTER_DOC_PRESET_LABELS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setDocLabel(preset)}
                  className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-semibold transition ${
                    docLabel === preset
                      ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                      : "bg-white text-slate-700 border-slate-300 hover:border-indigo-400"
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                  Document Name / Label *
                </label>
                <input
                  value={docLabel}
                  onChange={(e) => setDocLabel(e.target.value)}
                  placeholder="e.g. GST Certificate, Director Aadhaar"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                  Select File(s) — max 15 MB each
                </label>
                <input
                  type="file"
                  multiple
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.doc,.docx,.xls,.xlsx,.csv,.txt,.xml,.json"
                  onChange={(e) => setSelectedFiles(Array.from(e.target.files ?? []))}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                />
              </div>
            </div>
            {selectedFiles.length > 0 && (
              <div className="text-[11px] text-indigo-900 font-medium">
                Ready to upload: {selectedFiles.map((f) => `${f.name} (${formatBytes(f.size)})`).join(", ")}
              </div>
            )}
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={uploading || selectedFiles.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#3f31b8] disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5" />
                {uploading ? "Uploading to VPS..." : "Upload & Save Document"}
              </button>
            </div>
          </form>

          {localMsg && (
            <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900">
              {localMsg}
            </div>
          )}
          {localErr && (
            <div role="alert" className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-900">
              {localErr}
            </div>
          )}

          <div className="space-y-2">
            <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
              Saved Documents ({docs.length})
            </div>
            {loading ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
                Loading saved documents...
              </div>
            ) : docs.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
                No documents attached yet. Use the form above to attach GST Certificate, KYC, PAN, Aadhaar, or Agreements anytime.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 overflow-hidden">
                {docs.map((doc) => (
                  <div key={doc.id} className="flex flex-wrap items-center justify-between gap-3 bg-white px-3.5 py-2.5 hover:bg-slate-50">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <FileText className="h-4 w-4 text-[#4c3cce] shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                            {doc.doc_label}
                          </span>
                          <span className="text-xs font-semibold text-slate-900 truncate">{doc.file_name}</span>
                        </div>
                        <div className="text-[10.5px] text-slate-500 mt-0.5">
                          {formatBytes(Number(doc.file_size || 0))} • {doc.uploaded_by || "user"} • {formatIst(doc.created_at)} IST
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <a
                        href={doc.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-[#4c3cce] hover:bg-indigo-100"
                      >
                        <ExternalLink className="h-3 w-3" /> Open
                      </a>
                      <a
                        href={`${doc.url}?download=1`}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                        title="Download"
                      >
                        <Download className="h-3 w-3" />
                      </a>
                      <button
                        type="button"
                        disabled={deletingId === doc.id}
                        onClick={() => void handleDelete(doc)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                        title="Remove document (logged in Edit Log)"
                      >
                        <Trash2 className="h-3 w-3" /> {deletingId === doc.id ? "..." : "Remove"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
