"use client";

import { useRef, useState } from "react";
import {
  buildFullGstinFromParts,
  GST_STATE_CODES,
  smartAutocompleteGstin,
  verifyGstinChecksum,
} from "@/lib/gstin-utils";

interface GstSmartInputProps {
  value: string;
  onChange: (nextGstin: string, meta?: { autoCompleted: boolean; pan?: string; stateName?: string }) => void;
  placeholder?: string;
  className?: string;
  required?: boolean;
  knownParties?: Array<{ name: string; gstin?: string | null; pan?: string | null }>;
  onSelectKnownGstin?: (gstin: string) => void;
}

export function GstSmartInput({
  value,
  onChange,
  placeholder = "Enter State+PAN (e.g. 07ABCDE1234D -> auto 1Z+check)",
  className = "",
  required = false,
  knownParties = [],
  onSelectKnownGstin,
}: GstSmartInputProps) {
  const prevRef = useRef<string>(value);
  const [focused, setFocused] = useState(false);

  const clean = (value || "").toUpperCase();
  const hasBase12 = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]/.test(clean);
  const entityDigit = clean.length >= 13 ? clean[12] : "1";
  const isValidFull = clean.length === 15 && verifyGstinChecksum(clean);

  // Suggestions from known saved parties/cache or matching Indian GST states
  const q = clean.trim();
  const partyMatches =
    q.length >= 1 && q.length < 15
      ? knownParties
          .filter(
            (p) =>
              (p.gstin && p.gstin.toUpperCase().includes(q)) ||
              p.name.toUpperCase().includes(q)
          )
          .slice(0, 5)
      : [];

  const stateMatches =
    q.length >= 1 && q.length <= 4 && !hasBase12
      ? GST_STATE_CODES.filter(
          (s) => s.code.startsWith(q) || s.name.toUpperCase().includes(q)
        ).slice(0, 5)
      : [];

  function handleInputChange(nextRaw: string) {
    const out = smartAutocompleteGstin(nextRaw, prevRef.current);
    prevRef.current = out.value;
    onChange(out.value, {
      autoCompleted: out.autoCompleted,
      pan: out.pan,
      stateName: out.stateName,
    });
  }

  function applyEntityDigit(digit: string) {
    if (!hasBase12) return;
    const rebuilt = buildFullGstinFromParts(clean.slice(0, 12), digit);
    prevRef.current = rebuilt;
    onChange(rebuilt, {
      autoCompleted: true,
      pan: rebuilt.slice(2, 12),
      stateName: GST_STATE_CODES.find((s) => s.code === rebuilt.slice(0, 2))?.name || "",
    });
  }

  return (
    <div className="relative space-y-1">
      <div className="relative">
        <input
          required={required}
          value={value}
          maxLength={15}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 160)}
          onChange={(e) => handleInputChange(e.target.value)}
          placeholder={placeholder}
          className={`${
            className ||
            "w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono uppercase text-slate-900"
          }${isValidFull ? " pr-28" : ""}`}
        />
        {isValidFull && (
          <span className="absolute right-2 top-1/2 -translate-y-1/2 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800 pointer-events-none">
            ✓ {entityDigit}Z Check OK
          </span>
        )}
      </div>

      {/* Quick 1Z / 2Z / 3Z Entity Registration Switcher once State + PAN (12 chars) is present */}
      {hasBase12 && (
        <div className="flex flex-wrap items-center gap-1 text-[10px] text-slate-500">
          <span>Auto Entity+CheckDigit:</span>
          {["1", "2", "3", "4"].map((d) => (
            <button
              key={d}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                applyEntityDigit(d);
              }}
              className={`rounded border px-1.5 py-0.5 font-mono font-bold transition ${
                entityDigit === d
                  ? "border-[#4c3cce] bg-indigo-50 text-[#4c3cce]"
                  : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
              }`}
            >
              {d}Z
            </button>
          ))}
          {clean.length === 15 && !isValidFull && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                applyEntityDigit(entityDigit);
              }}
              className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 font-semibold text-amber-800"
            >
              Fix Check Digit
            </button>
          )}
        </div>
      )}

      {/* Autocomplete Suggestions Dropdown */}
      {focused && (partyMatches.length > 0 || stateMatches.length > 0) && (
        <div className="absolute z-40 mt-0.5 w-full rounded-lg border border-slate-200 bg-white shadow-xl text-xs max-h-48 overflow-y-auto">
          {partyMatches.map((p) => (
            <button
              key={`${p.gstin}-${p.name}`}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                const g = (p.gstin || "").toUpperCase();
                prevRef.current = g;
                onChange(g, { autoCompleted: true, pan: g.slice(2, 12) });
                onSelectKnownGstin?.(g);
                setFocused(false);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-indigo-50 flex items-center justify-between gap-2 border-b border-slate-100 last:border-b-0"
            >
              <span className="font-mono font-bold text-[#4c3cce]">{p.gstin}</span>
              <span className="truncate text-slate-600">{p.name}</span>
            </button>
          ))}
          {stateMatches.map((s) => (
            <button
              key={s.code}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                prevRef.current = s.code;
                onChange(s.code, { autoCompleted: false, stateName: s.name });
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-slate-50 flex items-center justify-between border-b border-slate-100 last:border-b-0"
            >
              <span className="font-mono font-bold text-slate-800">{s.code}</span>
              <span className="text-slate-600">{s.name} — enter 10-char PAN next</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
