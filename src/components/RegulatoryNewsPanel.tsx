"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import { ExternalLink, Filter, MapPin, Newspaper, RefreshCw, Search, X } from "lucide-react";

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
  ["LABOUR_LAW", "Labour / EPF / ESIC"],
  ["FOREX_FEMA", "Forex / FEMA"],
  ["AS_IND_AS", "AS / Ind AS"],
] as const;

const AREAS = [
  { key: "ALL", label: "All Areas / Jurisdictions", rx: null },
  { key: "PAN_INDIA", label: "Pan-India (CBIC / CBDT / SC)", rx: /\b(cbic|cbdt|supreme court|gst council|rbi|mca|sebi|epfo|esic|finance act|notification|circular|india)\b/i },
  { key: "DELHI_NCR", label: "Delhi / NCR / Haryana / Noida", rx: /\b(delhi|ncr|noida|gurgaon|gurugram|haryana|faridabad|ghaziabad|punjab|chandigarh)\b/i },
  { key: "MAHARASHTRA", label: "Maharashtra / Mumbai / Pune", rx: /\b(maharashtra|mumbai|pune|bombay|nagpur|thane|nashik)\b/i },
  { key: "GUJARAT", label: "Gujarat / Ahmedabad / Surat", rx: /\b(gujarat|ahmedabad|surat|vadodara|rajkot|gandhinagar)\b/i },
  { key: "KARNATAKA", label: "Karnataka / Bengaluru", rx: /\b(karnataka|bengaluru|bangalore|mysuru|hubballi)\b/i },
  { key: "TAMIL_NADU", label: "Tamil Nadu / Chennai / Kerala", rx: /\b(tamil nadu|chennai|madras|coimbatore|kerala|kochi|ernakulam)\b/i },
  { key: "UP_NORTH", label: "UP / Rajasthan / MP / Bihar", rx: /\b(uttar pradesh|allahabad|lucknow|kanpur|rajasthan|jaipur|jodhpur|madhya pradesh|indore|bhopal|bihar|patna|uttarakhand)\b/i },
  { key: "EAST_WEST_BENGAL", label: "West Bengal / Odisha / Assam", rx: /\b(west bengal|kolkata|calcutta|odisha|orissa|cuttack|assam|guwahati|jharkhand|ranchi)\b/i },
  { key: "SOUTH_AP_TS", label: "Telangana / Andhra Pradesh", rx: /\b(telangana|hyderabad|andhra pradesh|amaravati|visakhapatnam|vijayawada)\b/i },
  { key: "INTERNATIONAL", label: "International / FEMA / Customs", rx: /\b(fema|forex|customs|export|import|dtaa|oecd|pillar two|wto|usd|international)\b/i },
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

function matchesArea(item: NewsItem, areaKey: string): boolean {
  if (areaKey === "ALL") return true;
  const area = AREAS.find((a) => a.key === areaKey);
  if (!area?.rx) return true;
  return area.rx.test(`${item.title} ${item.summary} ${item.source} ${item.category}`);
}

export function RegulatoryNewsPanel({
  fullPage = false,
  showOpenNewTab = false,
  entityId,
}: {
  fullPage?: boolean;
  showOpenNewTab?: boolean;
  entityId?: string;
}) {
  const [category, setCategory] = useState("ALL");
  const [area, setArea] = useState("ALL");
  const [sourceFilter, setSourceFilter] = useState("ALL");
  const [dateWindow, setDateWindow] = useState<"ALL" | "7D" | "30D">("ALL");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<NewsItem[]>([]);
  const [sourcesOk, setSourcesOk] = useState<string[]>([]);
  const [sourcesFailed, setSourcesFailed] = useState<string[]>([]);
  const [fetchedAt, setFetchedAt] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const load = useCallback(async (cat: string, force = false) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/news/regulatory?category=${encodeURIComponent(cat)}&force=${force ? "1" : "0"}`, { cache: "no-store" });
      if (!res.ok) {
        setErrorMsg(`Feed unavailable (HTTP ${res.status})`);
        return;
      }
      const j = (await res.json().catch(() => ({}))) as {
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
    } catch {
      setErrorMsg("Could not reach live regulatory RSS feed right now.");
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

  const uniqueSources = useMemo(() => {
    const s = new Set<string>();
    items.forEach((it) => {
      if (it.source) s.add(it.source);
    });
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    const refMs = fetchedAt ? Date.parse(fetchedAt) : 0;
    const cutoff =
      refMs > 0 && dateWindow === "7D"
        ? refMs - 7 * 86400000
        : refMs > 0 && dateWindow === "30D"
          ? refMs - 30 * 86400000
          : 0;

    return items.filter((it) => {
      if (!matchesArea(it, area)) return false;
      if (sourceFilter !== "ALL" && it.source !== sourceFilter) return false;
      if (cutoff > 0 && it.pubDate) {
        const dt = Date.parse(it.pubDate);
        if (!Number.isNaN(dt) && dt < cutoff) return false;
      }
      if (q) {
        const hay = `${it.title} ${it.summary} ${it.source} ${it.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, area, sourceFilter, dateWindow, query, fetchedAt]);

  const visibleItems = fullPage ? filteredItems.slice(0, 48) : filteredItems.slice(0, 12);

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="h-8 w-8 rounded-lg bg-indigo-50 border border-indigo-200 flex items-center justify-center shrink-0">
            <Newspaper className="h-4 w-4 text-[#4c3cce]" />
          </div>
          <div className="min-w-0">
            <div className="font-bold text-slate-900 flex flex-wrap items-center gap-2">
              <span>Regulatory, GST, Tax, Court-Law &amp; Business News</span>
              <span className="rounded-full bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[10px] font-semibold text-[#4c3cce]">
                {filteredItems.length} Articles
              </span>
            </div>
            <div className="text-[10px] text-slate-500 break-words">
              {sourcesOk.length > 0 ? `Live RSS: ${sourcesOk.join(", ")}` : "Connecting live tax RSS feeds..."}
              {sourcesFailed.length > 0 ? ` • Unavailable: ${sourcesFailed.join(", ")}` : ""}
              {fetchedAt && Number.isFinite(Date.parse(fetchedAt)) ? ` • Updated ${new Date(fetchedAt).toLocaleTimeString("en-IN")}` : ""}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {showOpenNewTab && (
            <a
              href={`/?tab=news&entityId=${encodeURIComponent(entityId || "ALL")}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:text-[#4c3cce]"
            >
              Open in New Tab <ExternalLink className="h-3 w-3" />
            </a>
          )}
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
      </div>

      {/* Category Chips */}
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

      {/* Area-wise, Source-wise, Date Window & Search Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
        <label className="flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2 py-1.5 min-w-0">
          <MapPin className="h-3.5 w-3.5 text-[#4c3cce] shrink-0" />
          <select
            aria-label="Filter news by area or state"
            value={area}
            onChange={(e) => setArea(e.target.value)}
            className="w-full min-w-0 bg-transparent text-[11px] font-medium text-slate-800 outline-none"
          >
            {AREAS.map((a) => (
              <option key={a.key} value={a.key}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2 py-1.5 min-w-0">
          <Filter className="h-3.5 w-3.5 text-slate-500 shrink-0" />
          <select
            aria-label="Filter news by source"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            className="w-full min-w-0 bg-transparent text-[11px] font-medium text-slate-800 outline-none"
          >
            <option value="ALL">All Sources ({uniqueSources.length})</option>
            {uniqueSources.map((src) => (
              <option key={src} value={src}>
                {src}
              </option>
            ))}
          </select>
        </label>
        <select
          aria-label="Filter news by date window"
          value={dateWindow}
          onChange={(e) => setDateWindow(e.target.value as "ALL" | "7D" | "30D")}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-800"
        >
          <option value="ALL">All Dates</option>
          <option value="7D">Last 7 Days</option>
          <option value="30D">Last 30 Days</option>
        </select>
        <div className="flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2 py-1.5 min-w-0">
          <Search className="h-3.5 w-3.5 text-slate-400 shrink-0" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search section, circular, High Court..."
            className="w-full min-w-0 bg-transparent text-[11px] outline-none"
          />
          {(query || area !== "ALL" || sourceFilter !== "ALL" || dateWindow !== "ALL") && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setArea("ALL");
                setSourceFilter("ALL");
                setDateWindow("ALL");
              }}
              title="Reset news filters"
              aria-label="Reset news filters"
              className="text-slate-400 hover:text-slate-700 shrink-0"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] font-medium text-amber-900">
          {errorMsg}
        </div>
      )}

      {visibleItems.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-6 text-center text-slate-500 text-[11px]">
          {loading
            ? "Loading live tax & court-law RSS feeds..."
            : "No articles matched the selected area/source/keyword filter (try switching Area to All Areas or Refresh Feed)."}
        </div>
      ) : (
        <div className={`grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 ${fullPage ? "" : "max-h-[340px] overflow-y-auto"}`}>
          {visibleItems.map((it) => (
            <a
              key={it.id}
              href={it.link}
              target="_blank"
              rel="noopener noreferrer"
              className="group rounded-lg border border-slate-200 hover:border-[#4c3cce] hover:bg-indigo-50/30 p-3 flex flex-col justify-between gap-2 transition"
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-1.5">
                  <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${CAT_BADGE[it.category] || CAT_BADGE.GENERAL}`}>
                    {it.category.replace("_", " ")}
                  </span>
                  <span className="text-[9px] text-slate-400 truncate max-w-[140px]">{it.source}</span>
                </div>
                <div className="font-semibold text-slate-900 group-hover:text-[#4c3cce] leading-snug line-clamp-2">
                  {it.title}
                </div>
                {it.summary && (
                  <div className="text-[10px] text-slate-500 line-clamp-3">{it.summary}</div>
                )}
              </div>
              <div className="flex items-center justify-between text-[9px] text-slate-400 pt-1.5 border-t border-slate-100">
                <span>{it.pubDate && Number.isFinite(Date.parse(it.pubDate)) ? formatDateDdMmYy(it.pubDate) : ""}</span>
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
