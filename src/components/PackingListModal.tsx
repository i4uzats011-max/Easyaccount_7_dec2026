"use client";

import { useEffect, useMemo } from "react";
import {
  Boxes,
  MapPin,
  Plus,
  Printer,
  Trash2,
  X,
  ArrowDownToLine,
  Layers,
} from "lucide-react";
import {
  PACKING_PRESETS,
  PACKING_UNIT_SUGGESTIONS,
  computeEntryFormulaLabel,
  computeEntryLevelBreakdowns,
  computeEntryTotalUnits,
  computePackingSummary,
  getEntryBaseUnit,
  makeEmptyPackingEntry,
  type PackingHierarchyLevel,
  type PackingListData,
  type PackingListEntry,
} from "@/lib/packing-list";

export interface InvoiceRowOption {
  id: string;
  label: string;
  qty: string;
  unit: string;
}

export interface PackingListModalProps {
  open: boolean;
  onClose: () => void;
  value: PackingListData;
  onChange: (next: PackingListData) => void;
  invoiceRows: InvoiceRowOption[];
  invoiceNumber?: string;
  partyName?: string;
  companyName?: string;
  onApplyQtyToRow: (rowId: string, totalQty: number, baseUnit: string) => void;
}

function escapeHtml(s: string): string {
  return String(s || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function PackingListModal({
  open,
  onClose,
  value,
  onChange,
  invoiceRows,
  invoiceNumber,
  partyName,
  companyName,
  onApplyQtyToRow,
}: PackingListModalProps) {
  const summary = useMemo(() => computePackingSummary(value), [value]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [open, onClose]);

  if (!open) return null;

  const isDispatch = value.direction === "DISPATCH";

  function updateEntry(entryId: string, patch: Partial<PackingListEntry>) {
    onChange({
      ...value,
      enabled: true,
      entries: value.entries.map((e) => (e.id === entryId ? { ...e, ...patch } : e)),
    });
  }

  function updateLevel(entry: PackingListEntry, levelIdx: number, patch: Partial<PackingHierarchyLevel>) {
    const nextLevels = entry.levels.map((l, i) => (i === levelIdx ? { ...l, ...patch } : l));
    updateEntry(entry.id, { levels: nextLevels });
  }

  function addLevel(entry: PackingListEntry) {
    const suggestions = ["Carton", "Box", "Packet", "Pouch", "Pcs"];
    const nextLabel = suggestions.find((s) => !entry.levels.some((l) => l.label.toLowerCase() === s.toLowerCase())) || "Unit";
    updateEntry(entry.id, {
      levels: [...entry.levels, { label: nextLabel, count: 1 }],
    });
  }

  function removeLevel(entry: PackingListEntry, levelIdx: number) {
    if (entry.levels.length <= 1) return;
    updateEntry(entry.id, {
      levels: entry.levels.filter((_, i) => i !== levelIdx),
    });
  }

  function applyPreset(entry: PackingListEntry, presetId: string) {
    const p = PACKING_PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    updateEntry(entry.id, {
      levels: p.levels.map((l) => ({ label: l.label, count: l.count })),
    });
  }

  function addEntryFromRow(row?: InvoiceRowOption) {
    const next = makeEmptyPackingEntry(
      row?.label || "",
      row?.id,
      row?.unit
        ? [
            { label: "Carton", count: 1 },
            { label: "Packet", count: 1 },
            { label: row.unit.toUpperCase() === "PCS" ? "Pcs" : row.unit.toUpperCase(), count: Number(row.qty) > 0 ? Number(row.qty) : 1 },
          ]
        : undefined
    );
    onChange({
      ...value,
      enabled: true,
      entries: [...value.entries, next],
    });
  }

  function handlePrintPackingList() {
    const win = window.open("", "_blank", "width=960,height=720");
    if (!win) return;
    const rowsHtml = value.entries
      .map((e, i) => {
        const formula = computeEntryFormulaLabel(e);
        const total = computeEntryTotalUnits(e);
        const base = getEntryBaseUnit(e);
        return `<tr>
          <td>${i + 1}</td>
          <td><strong>${escapeHtml(e.itemName || "—")}</strong>${e.notes ? `<div style="font-size:10px;color:#555">${escapeHtml(e.notes)}</div>` : ""}</td>
          <td style="font-family:monospace">${escapeHtml(e.cartonRange || "—")}</td>
          <td>${escapeHtml(e.locationBin || "—")}</td>
          <td style="font-family:monospace">${escapeHtml(formula)}</td>
          <td style="text-align:right;font-family:monospace"><strong>${total.toLocaleString("en-IN")} ${escapeHtml(base)}</strong></td>
          <td style="text-align:right;font-family:monospace">${Number(e.grossWeightKg || 0).toFixed(2)} / ${Number(e.netWeightKg || 0).toFixed(2)}</td>
        </tr>`;
      })
      .join("");
    win.document.write(`<!doctype html><html><head><title>Packing List ${escapeHtml(invoiceNumber || "")}</title>
      <style>
        body{font-family:system-ui,Segoe UI,Arial,sans-serif;padding:24px;color:#0f172a}
        h1{margin:0 0 4px;font-size:20px}
        .meta{font-size:12px;color:#475569;margin-bottom:14px}
        table{width:100%;border-collapse:collapse;font-size:12px}
        th,td{border:1px solid #cbd5e1;padding:8px;text-align:left;vertical-align:top}
        th{background:#f1f5f9;font-size:11px;text-transform:uppercase}
        .sum{margin-top:14px;padding:10px;border:1px solid #cbd5e1;background:#f8fafc;font-size:12px}
      </style></head><body>
      <h1>${isDispatch ? "DISPATCH PACKING LIST" : "RECEIVE / INWARD PACKING LIST"}</h1>
      <div class="meta">
        <strong>${escapeHtml(companyName || "")}</strong> &nbsp;|&nbsp;
        Invoice: <strong>${escapeHtml(invoiceNumber || "Draft")}</strong> &nbsp;|&nbsp;
        Party: <strong>${escapeHtml(partyName || "—")}</strong>
      </div>
      <table>
        <thead><tr>
          <th>#</th><th>Item / Stock</th><th>Carton / Mark</th><th>Location / Rack</th>
          <th>Nested Hierarchy (n × n × n)</th><th>Total Units</th><th>Gross / Net (kg)</th>
        </tr></thead>
        <tbody>${rowsHtml || '<tr><td colspan="7" style="text-align:center">No packing entries</td></tr>'}</tbody>
      </table>
      <div class="sum">
        <strong>Outer Packages:</strong> ${escapeHtml(summary.outerSummary || "0")} &nbsp;|&nbsp;
        <strong>Total Base Qty:</strong> ${escapeHtml(summary.baseUnitSummary || "0")} &nbsp;|&nbsp;
        <strong>Gross / Net Wt:</strong> ${summary.totalGrossWeightKg} kg / ${summary.totalNetWeightKg} kg &nbsp;|&nbsp;
        <strong>CBM:</strong> ${summary.totalCbm}
        ${value.remarks ? `<div style="margin-top:6px"><strong>Remarks:</strong> ${escapeHtml(value.remarks)}</div>` : ""}
      </div>
      <script>window.onload=()=>window.print()</script></body></html>`);
    win.document.close();
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/55 p-3 sm:p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 bg-[#1c1f2e] px-4 py-3 text-white">
          <div className="flex items-center gap-2">
            <Boxes className="h-5 w-5 text-emerald-300" />
            <div>
              <h2 className="text-sm font-bold leading-tight">
                Optional Nested Packing List ({isDispatch ? "Dispatch / Sales" : "Receive / Purchase"})
              </h2>
              <p className="text-[10.5px] text-slate-300">
                Track multi-level packing hierarchy (e.g. Carton × Box × Pcs) with rack/location &amp; weight.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-white/20 bg-white/10 p-0.5 text-[10.5px] font-bold">
              <button
                type="button"
                onClick={() => onChange({ ...value, direction: "DISPATCH" })}
                className={`rounded-md px-2.5 py-1 transition ${isDispatch ? "bg-emerald-500 text-white" : "text-slate-200 hover:bg-white/10"}`}
              >
                Dispatch
              </button>
              <button
                type="button"
                onClick={() => onChange({ ...value, direction: "RECEIVE" })}
                className={`rounded-md px-2.5 py-1 transition ${!isDispatch ? "bg-sky-500 text-white" : "text-slate-200 hover:bg-white/10"}`}
              >
                Receive
              </button>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-2.5 py-1 text-[10.5px] font-bold">
              <input
                type="checkbox"
                checked={value.enabled}
                onChange={(e) => onChange({ ...value, enabled: e.target.checked })}
                className="accent-emerald-400"
              />
              {value.enabled ? "Enabled" : "Off"}
            </label>
            <button
              type="button"
              onClick={handlePrintPackingList}
              disabled={value.entries.length === 0}
              className="inline-flex items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1 text-[10.5px] font-bold hover:bg-white/25 disabled:opacity-40"
            >
              <Printer className="h-3.5 w-3.5" /> Print
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close packing list modal"
              className="rounded-lg p-1 text-slate-300 hover:bg-white/15 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Summary Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-indigo-50/60 px-4 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-3 text-slate-800">
            <span>
              <strong>Outer:</strong> <span className="font-mono font-bold text-[#4c3cce]">{summary.outerSummary || "0"}</span>
            </span>
            <span>
              <strong>Total Qty:</strong> <span className="font-mono font-bold text-emerald-800">{summary.baseUnitSummary || "0"}</span>
            </span>
            {(summary.totalGrossWeightKg > 0 || summary.totalNetWeightKg > 0) && (
              <span>
                <strong>Wt (G/N):</strong> <span className="font-mono">{summary.totalGrossWeightKg} / {summary.totalNetWeightKg} kg</span>
              </span>
            )}
            {summary.totalCbm > 0 && (
              <span>
                <strong>CBM:</strong> <span className="font-mono">{summary.totalCbm}</span>
              </span>
            )}
            {summary.locations.length > 0 && (
              <span className="inline-flex items-center gap-1 text-slate-600">
                <MapPin className="h-3 w-3 text-[#4c3cce]" /> {summary.locations.join(", ")}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {invoiceRows.filter((r) => r.label.trim()).length > 0 && (
              <select
                defaultValue=""
                onChange={(e) => {
                  const rowId = e.target.value;
                  if (!rowId) return;
                  const found = invoiceRows.find((r) => r.id === rowId);
                  if (found) addEntryFromRow(found);
                  e.target.value = "";
                }}
                className="rounded-lg border border-indigo-300 bg-white px-2 py-1 text-[10.5px] font-semibold text-[#4c3cce]"
              >
                <option value="">+ Add from Invoice Item...</option>
                {invoiceRows
                  .filter((r) => r.label.trim())
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label} ({r.qty} {r.unit})
                    </option>
                  ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => addEntryFromRow()}
              className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1 text-[11px] font-bold text-white hover:bg-[#3f31b8]"
            >
              <Plus className="h-3.5 w-3.5" /> Add Carton / Hierarchy Group
            </button>
          </div>
        </div>

        {/* Entries Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50">
          {value.entries.length === 0 ? (
            <div className="rounded-xl border-2 border-dashed border-slate-300 bg-white p-8 text-center space-y-3">
              <Layers className="mx-auto h-8 w-8 text-slate-400" />
              <div className="text-sm font-bold text-slate-800">
                Packing List is Optional — Add a Nested Packing Group Only When Needed
              </div>
              <p className="text-xs text-slate-500 max-w-lg mx-auto">
                Select a preset below to build multi-level packing hierarchies (e.g. 10 Carton × 12 Box × 24 Pcs = 2,880 Pcs) and apply the exact quantity straight into the invoice row.
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                {PACKING_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() =>
                      onChange({
                        ...value,
                        enabled: true,
                        entries: [
                          makeEmptyPackingEntry(
                            invoiceRows.find((r) => r.label.trim())?.label || "",
                            invoiceRows.find((r) => r.label.trim())?.id,
                            p.levels
                          ),
                        ],
                      })
                    }
                    className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-1.5 text-[11px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                  >
                    {p.name} <span className="font-mono font-normal text-slate-500">({p.example})</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            value.entries.map((entry, idx) => {
              const total = computeEntryTotalUnits(entry);
              const baseUnit = getEntryBaseUnit(entry);
              const formula = computeEntryFormulaLabel(entry);
              const breakdowns = computeEntryLevelBreakdowns(entry);
              return (
                <div key={entry.id} className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm space-y-3">
                  {/* Entry Top Row */}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end text-xs">
                    <div className="md:col-span-4">
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                        #{idx + 1} Stock Item / Description
                      </label>
                      <input
                        value={entry.itemName}
                        onChange={(e) => updateEntry(entry.id, { itemName: e.target.value })}
                        placeholder="Item name or SKU..."
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold text-slate-900"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">Link Invoice Row</label>
                      <select
                        value={entry.invoiceRowId || ""}
                        onChange={(e) => {
                          const rowId = e.target.value;
                          const matched = invoiceRows.find((r) => r.id === rowId);
                          updateEntry(entry.id, {
                            invoiceRowId: rowId || undefined,
                            ...(matched && !entry.itemName.trim() ? { itemName: matched.label } : {}),
                          });
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px]"
                      >
                        <option value="">(Unlinked)</option>
                        {invoiceRows.map((r, ri) => (
                          <option key={r.id} value={r.id}>
                            Row {ri + 1}: {r.label || "Blank"}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">Carton / Mark Range</label>
                      <input
                        value={entry.cartonRange || ""}
                        onChange={(e) => updateEntry(entry.id, { cartonRange: e.target.value })}
                        placeholder="CTN 1–500"
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <div className="md:col-span-3">
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">Location / Rack / Bin</label>
                      <input
                        value={entry.locationBin || ""}
                        onChange={(e) => updateEntry(entry.id, { locationBin: e.target.value })}
                        placeholder="e.g. Godown 1 • Rack A-12"
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                      />
                    </div>
                    <div className="md:col-span-1 flex justify-end">
                      <button
                        type="button"
                        onClick={() =>
                          onChange({
                            ...value,
                            entries: value.entries.filter((x) => x.id !== entry.id),
                          })
                        }
                        className="rounded-lg border border-rose-200 bg-rose-50 p-1.5 text-rose-600 hover:bg-rose-100"
                        title="Remove packing group"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {/* Nested Hierarchy Builder (n × n × n × ...) */}
                  <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[10.5px] font-extrabold uppercase tracking-wide text-[#4c3cce]">
                        Nested Hierarchy (Outer → Inner) — {entry.levels.length} Level{entry.levels.length === 1 ? "" : "s"}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <select
                          defaultValue=""
                          onChange={(e) => {
                            if (e.target.value) applyPreset(entry, e.target.value);
                            e.target.value = "";
                          }}
                          className="rounded border border-indigo-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-indigo-900"
                        >
                          <option value="">Apply Preset...</option>
                          {PACKING_PRESETS.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.example})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => addLevel(entry)}
                          className="inline-flex items-center gap-1 rounded border border-[#4c3cce] bg-white px-2 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                        >
                          <Plus className="h-3 w-3" /> Add Level (× n)
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {entry.levels.map((lvl, li) => (
                        <div key={li} className="inline-flex items-center gap-1.5">
                          {li > 0 && <span className="text-sm font-black text-[#4c3cce]">×</span>}
                          <div className="flex items-center gap-1 rounded-lg border border-slate-300 bg-white p-1 shadow-xs">
                            <input
                              type="number"
                              min={0}
                              step="any"
                              value={lvl.count}
                              onChange={(e) => {
                                const n = Number(e.target.value);
                                updateLevel(entry, li, { count: Number.isFinite(n) ? Math.max(0, n) : 0 });
                              }}
                              aria-label={`Level ${li + 1} count`}
                              className="w-20 rounded border border-slate-200 px-1.5 py-1 text-right font-mono text-xs font-bold text-slate-900 focus:border-[#4c3cce] focus:outline-none"
                            />
                            <input
                              list={`packing-unit-list-${entry.id}-${li}`}
                              value={lvl.label}
                              onChange={(e) => updateLevel(entry, li, { label: e.target.value })}
                              placeholder="Unit"
                              aria-label={`Level ${li + 1} unit`}
                              className="w-24 rounded border border-slate-200 px-1.5 py-1 text-xs font-semibold text-slate-800 focus:border-[#4c3cce] focus:outline-none"
                            />
                            <datalist id={`packing-unit-list-${entry.id}-${li}`}>
                              {PACKING_UNIT_SUGGESTIONS.map((u) => (
                                <option key={u} value={u} />
                              ))}
                            </datalist>
                            {entry.levels.length > 1 && (
                              <button
                                type="button"
                                onClick={() => removeLevel(entry, li)}
                                className="rounded p-0.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                title="Remove level"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Live Formula + Cumulative Breakdown */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-indigo-200/70">
                      <div className="space-y-0.5">
                        <div className="font-mono text-xs font-extrabold text-emerald-800">{formula}</div>
                        <div className="flex flex-wrap gap-2 text-[10px] text-slate-600">
                          {breakdowns.map((b, bi) => (
                            <span key={bi} className="rounded bg-white border border-slate-200 px-1.5 py-0.5 font-mono">
                              L{bi + 1}: <strong>{b.cumulativeQty.toLocaleString("en-IN")}</strong> {b.label}
                              {bi > 0 ? ` (${b.formula})` : ""}
                            </span>
                          ))}
                        </div>
                      </div>
                      {entry.invoiceRowId && total > 0 && (
                        <button
                          type="button"
                          onClick={() => onApplyQtyToRow(entry.invoiceRowId!, total, baseUnit)}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700"
                        >
                          <ArrowDownToLine className="h-3.5 w-3.5" /> Apply {total.toLocaleString("en-IN")} {baseUnit} to Row
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Optional Weight / CBM / Notes */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    <div>
                      <label className="block text-[9.5px] font-bold text-slate-500 mb-0.5">Gross Wt (kg)</label>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        value={entry.grossWeightKg || ""}
                        onChange={(e) => updateEntry(entry.id, { grossWeightKg: Math.max(0, Number(e.target.value) || 0) })}
                        placeholder="0.00"
                        className="w-full rounded-lg border border-slate-300 px-2 py-1 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[9.5px] font-bold text-slate-500 mb-0.5">Net Wt (kg)</label>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        value={entry.netWeightKg || ""}
                        onChange={(e) => updateEntry(entry.id, { netWeightKg: Math.max(0, Number(e.target.value) || 0) })}
                        placeholder="0.00"
                        className="w-full rounded-lg border border-slate-300 px-2 py-1 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[9.5px] font-bold text-slate-500 mb-0.5">Volume (CBM)</label>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        value={entry.cbm || ""}
                        onChange={(e) => updateEntry(entry.id, { cbm: Math.max(0, Number(e.target.value) || 0) })}
                        placeholder="0.00"
                        className="w-full rounded-lg border border-slate-300 px-2 py-1 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[9.5px] font-bold text-slate-500 mb-0.5">Packing Notes</label>
                      <input
                        value={entry.notes || ""}
                        onChange={(e) => updateEntry(entry.id, { notes: e.target.value })}
                        placeholder="Fragile / Batch / Seal No."
                        className="w-full rounded-lg border border-slate-300 px-2 py-1"
                      />
                    </div>
                  </div>
                </div>
              );
            })
          )}

          {/* Overall Remarks */}
          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Packing List Remarks / Shipping Marks (Optional)
            </label>
            <input
              value={value.remarks || ""}
              onChange={(e) => onChange({ ...value, remarks: e.target.value })}
              placeholder="e.g. Container seal #, palletized stacking instructions, unloading bay..."
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white px-4 py-2.5">
          <button
            type="button"
            onClick={() => {
              onChange({ ...value, enabled: false });
              onClose();
            }}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Turn Packing List Off
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-[#4c3cce] px-5 py-1.5 text-xs font-bold text-white hover:bg-[#3f31b8]"
            >
              Done — Keep Packing List ({summary.entryCount})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
