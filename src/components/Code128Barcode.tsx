"use client";

import { useMemo } from "react";
import { encodeCode128 } from "@/lib/code128";

interface Code128BarcodeProps {
  value: string;
  height?: number;
  className?: string;
}

export function Code128Barcode({ value, height = 44, className = "" }: Code128BarcodeProps) {
  const encoded = useMemo(() => encodeCode128((value || "").replace(/\s+/g, "")), [value]);

  return (
    <div className={`inline-flex flex-col items-center ${className}`}>
      <svg
        viewBox={`0 0 ${encoded.totalModules} ${height}`}
        preserveAspectRatio="none"
        className="w-full max-w-[260px] h-11 bg-white"
        role="img"
        aria-label={`Barcode ${encoded.value}`}
      >
        <rect width={encoded.totalModules} height={height} fill="#ffffff" />
        {encoded.bars.map((bar, idx) => (
          <rect key={idx} x={bar.x} y={0} width={bar.width} height={height} fill="#0f172a" />
        ))}
      </svg>
      <span className="font-mono text-[10px] tracking-wider text-slate-900 mt-0.5">{encoded.value}</span>
    </div>
  );
}
