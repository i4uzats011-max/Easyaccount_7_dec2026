"use client";

import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Newspaper, RefreshCw } from "lucide-react";

interface NewsItem {
  id: string;
  title: string;
  link: string;
  source: string;
  pubDate: string;
  summary: string;
  category: string;
}

const CATS = [
  ["ALL", "All Updates"],
  ["GST", "GST & Portal"],
  ["INCOME_TAX", "Income Tax"],
  ["COURT_LAW", "Court Law / ITAT"],
  ["TDS_FVU", "TDS / FVU"],
  ["CUSTOMS", "Customs"],
  ["COMPANIES_ACT", "Companies Act"],
  ["LABOUR_LAW", "Labour"],
  ["FOREX_FEMA", "Forex / FEMA"],
  ["AS_IND_AS", "AS / Ind AS"],
] as const;

const CAT_BADGE: Record<string, string> = {
  GST: "bg-indigo-100 text-indigo-900",
  INCOME_TAX: "bg-amber-100 text-amber-900",
  COURT_LAW: "bg-rose-100 text-rose-900",
  TDS_FVU: "bg-sky-100 text-sky-900",
  CUSTOMS: "bg-emerald-100 text-emerald-900",
  COMPANIES_ACT: "bg-slate-200 text-slate-900",
  LABOUR_LAW: "bg-purple-100 text-purple-900",
  FOREX_FEMA: "bg-teal-100 text-teal-900",
  AS_IND_AS: "bg-orange-100 text-orange-900",
  GENERAL: "bg-slate-100 text-slate-700",
};

export function RegulatoryNewsPanel() {
  const [category, setCategory] = useState("ALL");
  const [items, setItems] = useState<NewsItem[]>([]);
  const [sourcesOk, setSourcesOk] = useState<string[]>([]);
  const [sourcesFailed, setSourcesFailed] = useState<string[]>([]);
  const [fetchedAt, setFetchedAt] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (cat: string, force = false) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/news/regulatory?category=${encodeURIComponent(cat)}&force=${force ? "1" : "0"}`, { cache: "no-store" });
      if (!res.ok) return;
      const j = (await res.json()) as {
        ok?: boolean;
        items?: NewsItem[];
        sourcesOk?: string[];
        sourcesFailed?: string[];
        fetchedAt?: string;
      };
      if (j.ok) {
        setItems(j.items ?? []);
        setSourcesOk(j.sourcesOk ?? []);
        setSourcesFailed(j.sourcesFailed ?? []);
        setFetchedAt(j.fetchedAt ?? "");
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      void load(category, false);
    }, 0);
    return () => clearTimeout(t);
  }, [category, load]);

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="h-7 w-7 rounded-lg bg-indigo-50 border border-indigo-200 flex items-center justify-center">
            <Newspaper className="h-4 w-4 text-[#4c3cce]" />
          </div>
          <div>
            <div className="font-bold text-slate-900">
              Live Regulatory, GST Portal, Tax &amp; Court-Law News
            </div>
            <div className="text-[10px] text-slate-500">
              {sourcesOk.length > 0 ? `Live RSS: ${sourcesOk.join(", ")}` : "Connecting live tax RSS feeds..."}
              {sourcesFailed.length > 0 ? ` • Unavailable: ${sourcesFailed.join(", ")}` : ""}
              {fetchedAt ? ` • Updated ${new Date(fetchedAt).toLocaleTimeString("en-IN")}` : ""}
            </div>
          </div>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void load(category, true)}
          className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 text-[11px] font-semibold text-[#4c3cce] disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          Refresh Feed
        </button>
      </div>

      <div className="flex flex-wrap gap-1">
        {CATS.map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            onClick={() => setCategory(k)}
            className={`rounded-full px-2.5 py-1 text-[10px] font-semibold border transition ${
              category === k
                ? "bg-[#4c3cce] border-[#4c3cce] text-white"
                : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-indigo-50"
            }`}
          >
            {lbl}
          </button>
        ))}
      </div>

      {items.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-center text-slate-500 text-[11px]">
          {loading
            ? "Loading live tax & court-law RSS feeds..."
            : "No articles currently matched this filter (or live RSS feed temporarily unreachable)."}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-[340px] overflow-y-auto">
          {items.slice(0, 12).map((it) => (
            <a
              key={it.id}
              href={it.link}
              target="_blank"
              rel="noopener noreferrer"
              className="group rounded-lg border border-slate-200 hover:border-[#4c3cce] hover:bg-indigo-50/30 p-2.5 flex flex-col justify-between gap-1.5 transition"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-1.5">
                  <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${CAT_BADGE[it.category] || CAT_BADGE.GENERAL}`}>
                    {it.category.replace("_", " ")}
                  </span>
                  <span className="text-[9px] text-slate-400">{it.source}</span>
                </div>
                <div className="font-semibold text-slate-900 group-hover:text-[#4c3cce] leading-snug line-clamp-2">
                  {it.title}
                </div>
                {it.summary && (
                  <div className="text-[10px] text-slate-500 line-clamp-2">{it.summary}</div>
                )}
              </div>
              <div className="flex items-center justify-between text-[9px] text-slate-400 pt-1 border-t border-slate-100">
                <span>{it.pubDate ? new Date(it.pubDate).toLocaleDateString("en-IN") : ""}</span>
                <span className="inline-flex items-center gap-0.5 font-semibold text-[#4c3cce]">
                  Read <ExternalLink className="h-2.5 w-2.5" />
                </span>
              </div>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
