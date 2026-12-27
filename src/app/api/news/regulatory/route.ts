import { NextResponse, connection } from "next/server";
import { requireSessionUser } from "@/lib/auth/server";

export interface RegulatoryNewsItem {
  id: string;
  title: string;
  link: string;
  source: string;
  pubDate: string;
  summary: string;
  category:
    | "GST"
    | "INCOME_TAX"
    | "TDS_FVU"
    | "CUSTOMS"
    | "COMPANIES_ACT"
    | "LABOUR_LAW"
    | "FOREX_FEMA"
    | "COURT_LAW"
    | "AS_IND_AS"
    | "GENERAL";
}

const FEEDS = [
  { name: "TaxGuru", url: "https://taxguru.in/feed/" },
  { name: "PIB Finance", url: "https://pib.gov.in/RssMain.aspx?ModId=6&Lang=1&Regid=3" },
  { name: "CAclubindia", url: "https://www.caclubindia.com/rss/news.asp" },
];

let cache: { fetchedAt: number; items: RegulatoryNewsItem[]; sourcesOk: string[]; sourcesFailed: string[] } | null = null;
const CACHE_TTL_MS = 30 * 60 * 1000;

function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#8217;|&#8216;/g, "'")
    .replace(/&#8211;|&#8212;/g, "-")
    .replace(/&#(\d+);/g, (_, d) => {
      const cp = Number(d);
      return cp >= 32 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const cp = parseInt(h, 16);
      return cp >= 32 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function tagCategory(text: string): RegulatoryNewsItem["category"] {
  if (/high court|supreme court|itat|gstat|\b(?:hc|sc)\b|ruling|judgment|writ|order|bench/i.test(text)) return "COURT_LAW";
  if (/\bgst\b|gstr|cbic|gstn|e-?way|e-?invoice|itc\b|igst|cgst/i.test(text)) return "GST";
  if (/\btds\b|\btcs\b|fvu|26q|24q|27q|194[a-z]|protean|traces/i.test(text)) return "TDS_FVU";
  if (/customs|icegate|boe|bill of entry|rodtep|drawback|bcd\b|import duty/i.test(text)) return "CUSTOMS";
  if (/fema|rbi|forex|edpms|idpms|ecb|foreign exchange/i.test(text)) return "FOREX_FEMA";
  if (/companies act|mca|roc|sebi|dir-|aoc-4|mgt-7|nclt|msme/i.test(text)) return "COMPANIES_ACT";
  if (/epf|esic|esi\b|labour|labor|gratuity|bonus|wage/i.test(text)) return "LABOUR_LAW";
  if (/ind\s*as|\bicai\b|accounting standard|standards? on audit|\bsa\s*\d{3}\b/i.test(text)) return "AS_IND_AS";
  if (/income[- ]?tax|cbdt|itr\b|form\s*3cd|advance tax|43b|40a|269s/i.test(text)) return "INCOME_TAX";
  return "GENERAL";
}

function parseRssItems(xml: string, source: string): RegulatoryNewsItem[] {
  const blocks = xml.match(/<item[\s\S]*?<\/item>/gi) ?? [];
  const out: RegulatoryNewsItem[] = [];
  for (const blk of blocks.slice(0, 15)) {
    const title = decodeXml(blk.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || "");
    const link = decodeXml(blk.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || "");
    const pubDate = decodeXml(blk.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || "");
    const desc = decodeXml(blk.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || "").slice(0, 180);
    if (!title || !link || !/^https?:\/\//i.test(link)) continue;
    out.push({
      id: `${source}:${link}`.slice(0, 160),
      title,
      link,
      source,
      pubDate,
      summary: desc,
      category: tagCategory(`${title} ${desc}`),
    });
  }
  return out;
}

/**
 * GET /api/news/regulatory?category=ALL&force=0|1
 * Live Indian Tax, GST, Customs, Companies Act, Labour, FEMA & Court-Law RSS stream (30-min cache).
 */
export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const category = (url.searchParams.get("category") || "ALL").toUpperCase();
  const force = url.searchParams.get("force") === "1";

  if (!cache || force || Date.now() - cache.fetchedAt > CACHE_TTL_MS) {
    const results = await Promise.all(
      FEEDS.map(async (f) => {
        try {
          const res = await fetch(f.url, {
            signal: AbortSignal.timeout(4500),
            headers: { "User-Agent": "EasyAccountERP/1.0 (+https://erp.easyaccountindia.tech)" },
          });
          if (!res.ok) return { ok: false as const, name: f.name, items: [] as RegulatoryNewsItem[] };
          const xml = await res.text();
          return { ok: true as const, name: f.name, items: parseRssItems(xml, f.name) };
        } catch {
          return { ok: false as const, name: f.name, items: [] as RegulatoryNewsItem[] };
        }
      })
    );

    const seen = new Set<string>();
    const merged: RegulatoryNewsItem[] = [];
    for (const r of results) {
      for (const it of r.items) {
        const key = it.title.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(it);
      }
    }

    const safeTs = (s: string) => {
      const t = Date.parse(s || "");
      return Number.isFinite(t) ? t : 0;
    };
    cache = {
      fetchedAt: Date.now(),
      items: merged.sort((a, b) => safeTs(b.pubDate) - safeTs(a.pubDate)).slice(0, 45),
      sourcesOk: results.filter((r) => r.ok && r.items.length > 0).map((r) => r.name),
      sourcesFailed: results.filter((r) => !r.ok || r.items.length === 0).map((r) => r.name),
    };
  }

  const filtered =
    category === "ALL" ? cache.items : cache.items.filter((i) => i.category === category);

  return NextResponse.json({
    ok: true,
    fetchedAt: new Date(cache.fetchedAt).toISOString(),
    sourcesOk: cache.sourcesOk,
    sourcesFailed: cache.sourcesFailed,
    totalItems: cache.items.length,
    items: filtered.slice(0, 24),
  });
}
