"use client";

import { useCallback, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import { useLiveQuery } from "@neon/realtime-react";
import type { SealedLiveQuery } from "@neon/realtime/client";
import type { Voucher } from "@/db/schema";
import { useRealtimeReady } from "./RealtimeRoot";

interface Props {
  tenantId: string;
  initialVouchers: Voucher[];
  sealedQuery: SealedLiveQuery<Voucher>;
  onSelectVoucher: (voucher: Voucher) => void;
}

function VoucherTable({
  rows,
  onSelectVoucher,
}: {
  rows: Voucher[];
  onSelectVoucher: (voucher: Voucher) => void;
}) {
  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-slate-800 p-6 text-center text-xs text-slate-400">
        No vouchers posted yet. Post an entry in{" "}
        <span className="text-emerald-300">FB50 Voucher Entry</span> to watch it appear live.
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="border-b border-slate-800 text-slate-400">
          <tr>
            <th className="py-2 pr-3">Voucher #</th>
            <th className="py-2 pr-3">Type</th>
            <th className="py-2 pr-3">Date</th>
            <th className="py-2 pr-3">Party / Narration</th>
            <th className="py-2 pr-3 text-right">Amount (INR)</th>
            <th className="py-2 text-right">Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/70">
          {rows.slice(0, 12).map((v) => (
            <tr key={v.id} className="hover:bg-slate-800/40">
              <td className="py-2 pr-3 font-mono text-emerald-300">{v.voucher_number}</td>
              <td className="py-2 pr-3">
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-200">
                  {v.voucher_type}
                </span>
              </td>
              <td className="py-2 pr-3 text-slate-300 whitespace-nowrap">{formatDateDdMmYy(v.posting_date)}</td>
              <td className="py-2 pr-3 text-slate-200">
                {v.party_name || v.narration || "—"}
              </td>
              <td className="py-2 pr-3 text-right font-mono text-white">
                {Number(v.total_amount).toLocaleString("en-IN", {
                  minimumFractionDigits: 2,
                })}
              </td>
              <td className="py-2 text-right">
                <button
                  type="button"
                  onClick={() => onSelectVoucher(v)}
                  className="text-emerald-400 hover:underline"
                >
                  Inspect / Docs
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LiveVouchersSubscribed({
  tenantId,
  initialVouchers,
  sealedQuery,
  onSelectVoucher,
}: Props) {
  const [query] = useState(sealedQuery);

  const refreshQuery = useCallback(async () => {
    const res = await fetch("/api/accounting/live", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId }),
    });
    if (!res.ok) throw new Error(`Realtime renewal failed (${res.status})`);
    const parsed = (await res.json().catch(() => null)) as SealedLiveQuery<Voucher> | null;
    if (!parsed) throw new Error("Realtime returned an invalid JSON payload");
    return parsed;
  }, [tenantId]);

  const { data, status, error } = useLiveQuery(query, {
    refreshQuery,
    initialData: initialVouchers,
  });

  const rows = data ?? initialVouchers;

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="flex items-center justify-between mb-3">
        <div>
          <h3 className="text-sm font-semibold text-white">
            Live Voucher Journal Stream (Neon Realtime)
          </h3>
          <p className="text-xs text-slate-400">
            Subscribes directly to Lakebase Postgres transactions across branches
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
            status === "live"
              ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
              : status === "error"
              ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
              : "bg-amber-500/15 text-amber-300 border border-amber-500/30"
          }`}
        >
          <span className="h-1.5 w-1.5 rounded-full bg-current" />
          {status === "error" ? "VPS Local" : status}
        </span>
      </div>

      {error && (
        <p className="mb-2 text-[11px] text-sky-300/90">
          Showing VPS local PostgreSQL ledger snapshot (use Refresh to pull latest entries).
        </p>
      )}
      <VoucherTable rows={[...rows]} onSelectVoucher={onSelectVoucher} />
    </div>
  );
}

export function LiveVouchersFeed(props: Props) {
  const ready = useRealtimeReady();
  if (!ready) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Live Voucher Journal Stream (Neon Realtime)
            </h3>
            <p className="text-xs text-slate-400">Connecting live SQL subscription...</p>
          </div>
          <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs text-amber-300">
            connecting
          </span>
        </div>
        <VoucherTable rows={props.initialVouchers} onSelectVoucher={props.onSelectVoucher} />
      </div>
    );
  }
  return <LiveVouchersSubscribed {...props} />;
}
