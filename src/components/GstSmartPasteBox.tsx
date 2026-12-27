"use client";

import { useState } from "react";
import { parseGstPortalCopiedText, type ParsedGstPortalDetails } from "@/lib/gst-portal-parser";

interface Props {
  gstin: string;
  compact?: boolean;
  onParsed: (details: ParsedGstPortalDetails) => void;
  onStatus?: (msg: string) => void;
}

export function GstSmartPasteBox({ gstin, compact = false, onParsed, onStatus }: Props) {
  const [open, setOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function processAndSave(raw: string) {
    if (!raw.trim()) return;
    const parsed = parseGstPortalCopiedText(raw, gstin);
    onParsed(parsed);

    if (parsed.gstin.length === 15) {
      setSaving(true);
      try {
        const res = await fetch("/api/gst/lookup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(parsed),
        });
        if (res.ok) {
          const msg = `Smart-Parsed & saved ${parsed.gstin} (${parsed.tradeName || parsed.legalName || "Profile"}) to free DB Cache!`;
          setFeedback(msg);
          onStatus?.(msg);
        } else {
          setFeedback(
            `Parsed ${parsed.foundFields} fields (${parsed.tradeName || "check fields"}). Check 15-char GSTIN to cache.`
          );
        }
      } catch {
        setFeedback(`Parsed ${parsed.foundFields} fields locally.`);
      } finally {
        setSaving(false);
      }
    } else {
      setFeedback(`Parsed ${parsed.foundFields} fields into form.`);
    }
  }

  function handleOpenPortalAndCopy() {
    const clean = gstin.trim().toUpperCase();
    if (clean && typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(clean).catch(() => {});
    }
    setOpen(true);
    setFeedback(
      clean
        ? `Copied ${clean} to clipboard. Solve CAPTCHA on GST Portal, copy taxpayer details (Ctrl+A / Ctrl+C), and paste below.`
        : "Solve CAPTCHA on GST Portal, copy taxpayer details, and paste below."
    );
    if (typeof window !== "undefined") {
      window.open("https://services.gst.gov.in/services/searchtp", "_blank", "noopener,noreferrer");
    }
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <button
          type="button"
          onClick={handleOpenPortalAndCopy}
          className="rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 font-semibold text-[#4c3cce] hover:bg-indigo-100"
        >
          Open GST Portal (Copy GSTIN) ↗
        </button>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="rounded-md border border-slate-200 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-50"
        >
          {open ? "Hide Smart Paste" : "Paste GST Portal Details"}
        </button>
      </div>

      {open && (
        <div
          className={`rounded-lg border border-indigo-200 bg-indigo-50/50 ${
            compact ? "p-2" : "p-2.5"
          } space-y-1.5`}
        >
          <div className="text-[10px] font-semibold text-indigo-900">
            1. Open GST Portal → 2. Solve CAPTCHA → 3. Select &amp; Copy result text → 4. Paste below (₹0 auto-fill + DB cache)
          </div>
          <textarea
            rows={compact ? 2 : 3}
            value={pasteText}
            onChange={(e) => {
              setPasteText(e.target.value);
            }}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData("text");
              if (pasted && pasted.trim().length > 25) {
                setTimeout(() => void processAndSave(pasted), 0);
              }
            }}
            placeholder="Paste copied GST portal taxpayer details here (Legal Name, Trade Name, Principal Place of Business...)"
            className="w-full rounded-md border border-indigo-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-900 font-mono"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-slate-600 truncate">
              {saving ? "Saving to free DB cache..." : feedback || "Auto-parses immediately on paste."}
            </span>
            <button
              type="button"
              disabled={!pasteText.trim() || saving}
              onClick={() => void processAndSave(pasteText)}
              className="shrink-0 rounded-md bg-[#4c3cce] px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
            >
              Parse &amp; Fill
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
