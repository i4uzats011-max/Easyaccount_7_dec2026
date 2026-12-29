import { NextResponse, connection } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { csvSafeCell } from "@/lib/csv-safe";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

type RowObj = Record<string, unknown>;

function rowsOf<T = RowObj>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  if (res && typeof res === "object" && "rows" in res && Array.isArray((res as { rows?: unknown }).rows)) {
    return (res as { rows: T[] }).rows;
  }
  return [];
}

function normStrictName(raw: string): string {
  return String(raw || "")
    .toUpperCase()
    .replace(/\b(M\/S|MS\.?|SHRI|SRI|SMT|MESSRS)\b/g, " ")
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/[^A-Z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function normCompact(raw: string): string {
  return normStrictName(raw).replace(/\s+/g, "");
}

function normBaseCorporate(raw: string): string {
  return normStrictName(raw)
    .replace(/\b(PRIVATE|PVT|LIMITED|LTD|INCORPORATED|INC|CO|COMPANY|LLP|OPC)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function xmlEsc(v: unknown): string {
  return String(v ?? "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function excelSafe(v: unknown): string {
  const s = String(v ?? "");
  return s && ["=", "+", "-", "@", "\t", "\r"].includes(s[0]) ? `'${s}` : s;
}

function fmtDrCr(n: number): string {
  if (Math.abs(n) < 0.005) return "0.00";
  return `${Math.abs(n).toFixed(2)} ${n >= 0 ? "Dr" : "Cr"}`;
}

interface EntityRow {
  id: string;
  companyCode: string;
  name: string;
  entityRole: string;
  gstin: string;
  parentEntityId: string;
  normStrict: string;
  normCompact: string;
  normBase: string;
}

interface MatchedLedger {
  id: string;
  entityId: string;
  entityCode: string;
  name: string;
  parentGroupName: string;
  gstin: string;
  openingNet: number;
  periodDr: number;
  periodCr: number;
  closingNet: number;
  voucherCount: number;
  lastTxnDate: string;
  matchMethod: "GSTIN_EXACT" | "NAME_EXACT" | "NAME_BASE";
}

function matchLedgerToEntity(
  ledgerName: string,
  ledgerGstin: string,
  ownEntityId: string,
  allEntities: EntityRow[]
): { target: EntityRow; method: "GSTIN_EXACT" | "NAME_EXACT" | "NAME_BASE" } | null {
  const lGst = ledgerGstin.trim().toUpperCase();
  const hasValidGst = lGst.length === 15;

  // P1: Exact 15-char GSTIN match (100% authoritative — prevents INFINITY LINE vs INFINITY LINES collision!)
  if (hasValidGst) {
    const exactGst = allEntities.find((e) => e.id !== ownEntityId && e.gstin === lGst);
    if (exactGst) return { target: exactGst, method: "GSTIN_EXACT" };
  }

  const lStrict = normStrictName(ledgerName);
  const lCompact = normCompact(ledgerName);
  if (!lCompact || lCompact.length < 4) return null;

  // Ignore generic own-book accounts (Sales, Purchase, Cash, Bank, Duties & Taxes, etc.)
  if (/^(CASH|BANK|SALES|PURCHASE|ROUND OFF|CGST|SGST|IGST|TDS|TCS|SALARY|RENT|FREIGHT|DISCOUNT|PROFIT|CAPITAL|SUSPENSE)\b/.test(lStrict)) {
    return null;
  }

  // P2: Exact normalized name (never match if ledger has a DIFFERENT valid 15-char GSTIN!)
  for (const e of allEntities) {
    if (e.id === ownEntityId) continue;
    if (hasValidGst && e.gstin && e.gstin !== lGst) continue;
    if (e.normCompact && (e.normCompact === lCompact || e.normStrict === lStrict)) {
      return { target: e, method: "NAME_EXACT" };
    }
  }

  // P3: Base corporate name match (only when unique across entities AND no conflicting GSTIN)
  const lBase = normBaseCorporate(ledgerName);
  if (lBase.length >= 6) {
    const baseHits = allEntities.filter((e) => {
      if (e.id === ownEntityId) return false;
      if (hasValidGst && e.gstin && e.gstin !== lGst) return false;
      // Avoid confusing singular vs plural distinct names like "INFINITY LINE" vs "INFINITY LINES"
      return e.normBase === lBase && e.normBase.length >= 6;
    });
    if (baseHits.length === 1) {
      return { target: baseHits[0], method: "NAME_BASE" };
    }
  }

  return null;
}

function dateDiffDays(a: string, b: string): number {
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return 9999;
  return Math.abs(Math.round((ta - tb) / 86_400_000));
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = (url.searchParams.get("tenantId") || "").trim();
  if (!tenantId || !UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  await ensureErpSchemaReady();

  const reqMode = (url.searchParams.get("mode") || "summary").trim().toLowerCase();
  const fromParam = (url.searchParams.get("from") || "").trim();
  const toParam = (url.searchParams.get("to") || "").trim();
  const from = DATE_RE.test(fromParam) ? fromParam : "2017-07-01";
  const to = DATE_RE.test(toParam) ? toParam : "2028-03-31";
  const exportXls = url.searchParams.get("exportXls") === "true";
  const exportCsv = url.searchParams.get("exportCsv") === "true";

  try {
    const entRes = await db.execute(sql`
      SELECT id, company_code, name, COALESCE(entity_role, 'STANDALONE') AS entity_role,
             UPPER(TRIM(COALESCE(gstin, ''))) AS gstin,
             COALESCE(parent_entity_id::text, '') AS parent_entity_id
      FROM entities
      WHERE tenant_id = ${tenantId}::uuid
      ORDER BY name ASC
    `);
    const allEntities: EntityRow[] = rowsOf(entRes).map((r) => {
      const name = String(r.name || "");
      return {
        id: String(r.id),
        companyCode: String(r.company_code || ""),
        name,
        entityRole: String(r.entity_role || "STANDALONE"),
        gstin: String(r.gstin || "").trim().toUpperCase(),
        parentEntityId: String(r.parent_entity_id || ""),
        normStrict: normStrictName(name),
        normCompact: normCompact(name),
        normBase: normBaseCorporate(name),
      };
    });

    if (allEntities.length < 2) {
      return NextResponse.json({
        ok: true,
        period: { from, to },
        entityCount: allEntities.length,
        summary: { totalPairs: 0, matched: 0, mismatched: 0, oneSided: 0, zero: 0, totalAbsVariance: 0 },
        pairs: [],
      });
    }

    const entById = new Map(allEntities.map((e) => [e.id, e]));

    // Pull all ledgers & balances in one fast query
    const ledRes = await db.execute(sql`
      WITH party_gst AS (
        SELECT p.entity_id, LOWER(TRIM(p.name)) AS name_key,
               MAX(CASE WHEN LENGTH(TRIM(COALESCE(p.gstin,''))) = 15 THEN UPPER(TRIM(p.gstin)) ELSE '' END) AS gstin
        FROM party_profiles p
        WHERE p.tenant_id = ${tenantId}::uuid
        GROUP BY p.entity_id, LOWER(TRIM(p.name))
      ),
      agg AS (
        SELECT
          jl.account_id,
          COALESCE(SUM(CASE WHEN v.posting_date < ${from} THEN jl.debit::numeric - jl.credit::numeric ELSE 0 END), 0)::numeric AS prior_net,
          COALESCE(SUM(CASE WHEN v.posting_date >= ${from} AND v.posting_date <= ${to} THEN jl.debit::numeric ELSE 0 END), 0)::numeric AS p_dr,
          COALESCE(SUM(CASE WHEN v.posting_date >= ${from} AND v.posting_date <= ${to} THEN jl.credit::numeric ELSE 0 END), 0)::numeric AS p_cr,
          COUNT(DISTINCT CASE WHEN v.posting_date >= ${from} AND v.posting_date <= ${to} THEN v.id END)::int AS v_cnt,
          COALESCE(MAX(v.posting_date), '') AS last_txn_date
        FROM journal_lines jl
        JOIN vouchers v ON v.id = jl.voucher_id
        WHERE jl.tenant_id = ${tenantId}::uuid
          AND v.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          AND v.posting_date <= ${to}
        GROUP BY jl.account_id
      )
      SELECT
        a.id, a.entity_id, a.name,
        COALESCE(NULLIF(a.parent_group_name,''), a.sub_group, a.account_group) AS parent_group_name,
        COALESCE(pg.gstin, '') AS gstin,
        ((CASE WHEN UPPER(COALESCE(a.opening_balance_type,'DR')) = 'CR' THEN -ABS(COALESCE(a.opening_balance::numeric,0)) ELSE ABS(COALESCE(a.opening_balance::numeric,0)) END) + COALESCE(agg.prior_net,0))::numeric AS opening_net,
        COALESCE(agg.p_dr,0)::numeric AS p_dr,
        COALESCE(agg.p_cr,0)::numeric AS p_cr,
        ((CASE WHEN UPPER(COALESCE(a.opening_balance_type,'DR')) = 'CR' THEN -ABS(COALESCE(a.opening_balance::numeric,0)) ELSE ABS(COALESCE(a.opening_balance::numeric,0)) END) + COALESCE(agg.prior_net,0) + COALESCE(agg.p_dr,0) - COALESCE(agg.p_cr,0))::numeric AS closing_net,
        COALESCE(agg.v_cnt,0)::int AS v_cnt,
        COALESCE(agg.last_txn_date,'') AS last_txn_date
      FROM chart_of_accounts a
      LEFT JOIN party_gst pg ON pg.entity_id = a.entity_id AND pg.name_key = LOWER(TRIM(a.name))
      LEFT JOIN agg ON agg.account_id = a.id
      WHERE a.tenant_id = ${tenantId}::uuid
    `);

    const matchedLedgersByPairDir = new Map<string, MatchedLedger[]>();
    for (const r of rowsOf(ledRes)) {
      const ownEntId = String(r.entity_id || "");
      const ownEnt = entById.get(ownEntId);
      if (!ownEnt) continue;
      const lName = String(r.name || "");
      const lGst = String(r.gstin || "").trim().toUpperCase();
      const hit = matchLedgerToEntity(lName, lGst, ownEntId, allEntities);
      if (!hit) continue;

      const key = `${ownEntId}::${hit.target.id}`;
      const list = matchedLedgersByPairDir.get(key) ?? [];
      list.push({
        id: String(r.id),
        entityId: ownEntId,
        entityCode: ownEnt.companyCode,
        name: lName,
        parentGroupName: String(r.parent_group_name || ""),
        gstin: lGst,
        openingNet: Number(r.opening_net || 0),
        periodDr: Number(r.p_dr || 0),
        periodCr: Number(r.p_cr || 0),
        closingNet: Number(r.closing_net || 0),
        voucherCount: Number(r.v_cnt || 0),
        lastTxnDate: String(r.last_txn_date || ""),
        matchMethod: hit.method,
      });
      matchedLedgersByPairDir.set(key, list);
    }

    // Mode: Side-by-side voucher reconciliation for one selected pair (A <-> B)
    if (reqMode === "pair_diff") {
      const entityAId = (url.searchParams.get("entityA") || "").trim();
      const entityBId = (url.searchParams.get("entityB") || "").trim();
      if (!UUID_RE.test(entityAId) || !UUID_RE.test(entityBId)) {
        return NextResponse.json({ error: "Valid entityA and entityB UUIDs required" }, { status: 400 });
      }
      const entA = entById.get(entityAId);
      const entB = entById.get(entityBId);
      if (!entA || !entB) {
        return NextResponse.json({ error: "Entity pair not found in tenant" }, { status: 404 });
      }
      const aLedIds = (matchedLedgersByPairDir.get(`${entityAId}::${entityBId}`) ?? []).map((x) => x.id);
      const bLedIds = (matchedLedgersByPairDir.get(`${entityBId}::${entityAId}`) ?? []).map((x) => x.id);

      const fetchSideVch = async (accIds: string[], entId: string) => {
        if (accIds.length === 0) return [];
        const q = await db.execute(sql`
          SELECT
            v.id AS voucher_id,
            v.posting_date,
            v.voucher_number,
            v.voucher_type,
            COALESCE(v.supplier_invoice_no, '') AS ref_no,
            COALESCE(v.narration, '') AS narration,
            COALESCE(SUM(jl.debit::numeric), 0)::numeric AS dr,
            COALESCE(SUM(jl.credit::numeric), 0)::numeric AS cr
          FROM journal_lines jl
          JOIN vouchers v ON v.id = jl.voucher_id
          WHERE jl.tenant_id = ${tenantId}::uuid
            AND v.tenant_id = ${tenantId}::uuid
            AND v.entity_id = ${entId}::uuid
            AND v.status = 'POSTED'
            AND v.posting_date >= ${from}
            AND v.posting_date <= ${to}
            AND jl.account_id IN (${sql.join(accIds.map((id) => sql`${id}::uuid`), sql`, `)})
          GROUP BY v.id, v.posting_date, v.voucher_number, v.voucher_type, v.supplier_invoice_no, v.narration
          ORDER BY v.posting_date ASC, v.voucher_number ASC
        `);
        return rowsOf(q).map((r) => {
          const dr = Number(r.dr || 0);
          const cr = Number(r.cr || 0);
          return {
            voucherId: String(r.voucher_id),
            postingDate: String(r.posting_date || ""),
            voucherNumber: String(r.voucher_number || ""),
            voucherType: String(r.voucher_type || ""),
            refNo: String(r.ref_no || ""),
            narration: String(r.narration || ""),
            debit: dr,
            credit: cr,
            net: Number((dr - cr).toFixed(2)),
            matched: false,
            matchedWith: "",
          };
        });
      };

      const [sideA, sideB] = await Promise.all([
        fetchSideVch(aLedIds, entityAId),
        fetchSideVch(bLedIds, entityBId),
      ]);

      // Greedy opposite-sign match within ₹1.00 tolerance and ±10 days
      const usedB = new Set<number>();
      for (const a of sideA) {
        let bestIdx = -1;
        let bestDays = 999;
        for (let j = 0; j < sideB.length; j++) {
          if (usedB.has(j)) continue;
          const b = sideB[j];
          if (Math.abs(a.net + b.net) <= 1.0 && Math.abs(a.net) > 0.01) {
            const dd = dateDiffDays(a.postingDate, b.postingDate);
            if (dd <= 10 && dd < bestDays) {
              bestDays = dd;
              bestIdx = j;
            }
          }
        }
        if (bestIdx >= 0) {
          usedB.add(bestIdx);
          a.matched = true;
          a.matchedWith = `${sideB[bestIdx].voucherNumber} (${sideB[bestIdx].postingDate})`;
          sideB[bestIdx].matched = true;
          sideB[bestIdx].matchedWith = `${a.voucherNumber} (${a.postingDate})`;
        }
      }

      return NextResponse.json({
        ok: true,
        mode: "pair_diff",
        period: { from, to },
        entityA: { id: entA.id, name: entA.name, code: entA.companyCode, gstin: entA.gstin, ledgers: matchedLedgersByPairDir.get(`${entityAId}::${entityBId}`) ?? [] },
        entityB: { id: entB.id, name: entB.name, code: entB.companyCode, gstin: entB.gstin, ledgers: matchedLedgersByPairDir.get(`${entityBId}::${entityAId}`) ?? [] },
        sideA,
        sideB,
        stats: {
          aTotal: sideA.length,
          bTotal: sideB.length,
          aUnmatched: sideA.filter((x) => !x.matched).length,
          bUnmatched: sideB.filter((x) => !x.matched).length,
          matchedPairs: usedB.size,
          aNetSum: Number(sideA.reduce((s, x) => s + x.net, 0).toFixed(2)),
          bNetSum: Number(sideB.reduce((s, x) => s + x.net, 0).toFixed(2)),
        },
      });
    }

    // Build undirected pair list (A < B lexicographically)
    const pairKeys = new Set<string>();
    for (const dirKey of matchedLedgersByPairDir.keys()) {
      const [id1, id2] = dirKey.split("::");
      pairKeys.add(id1 < id2 ? `${id1}::${id2}` : `${id2}::${id1}`);
    }

    const pairs = Array.from(pairKeys).map((pk) => {
      const [idA, idB] = pk.split("::");
      const entA = entById.get(idA)!;
      const entB = entById.get(idB)!;
      const aL = matchedLedgersByPairDir.get(`${idA}::${idB}`) ?? [];
      const bL = matchedLedgersByPairDir.get(`${idB}::${idA}`) ?? [];

      const sumSide = (arr: MatchedLedger[]) => ({
        opening: Number(arr.reduce((s, x) => s + x.openingNet, 0).toFixed(2)),
        periodDr: Number(arr.reduce((s, x) => s + x.periodDr, 0).toFixed(2)),
        periodCr: Number(arr.reduce((s, x) => s + x.periodCr, 0).toFixed(2)),
        closing: Number(arr.reduce((s, x) => s + x.closingNet, 0).toFixed(2)),
        voucherCount: arr.reduce((s, x) => s + x.voucherCount, 0),
        lastDate: arr.reduce((mx, x) => (x.lastTxnDate > mx ? x.lastTxnDate : mx), ""),
      });
      const aSum = sumSide(aL);
      const bSum = sumSide(bL);
      const variance = Number((aSum.closing + bSum.closing).toFixed(2));
      const bothEmpty = aL.length > 0 && bL.length > 0 && Math.abs(aSum.closing) < 0.01 && Math.abs(bSum.closing) < 0.01 && aSum.voucherCount === 0 && bSum.voucherCount === 0;
      const status: "MATCHED" | "MISMATCHED" | "ONE_SIDED" | "ZERO" =
        bothEmpty
          ? "ZERO"
          : aL.length === 0 || bL.length === 0
            ? Math.abs(aSum.closing) < 0.01 && Math.abs(bSum.closing) < 0.01
              ? "ZERO"
              : "ONE_SIDED"
            : Math.abs(variance) <= 1.0
              ? "MATCHED"
              : "MISMATCHED";

      const methods = Array.from(new Set([...aL, ...bL].map((x) => x.matchMethod)));
      return {
        pairKey: pk,
        entityA: { id: entA.id, code: entA.companyCode, name: entA.name, role: entA.entityRole, gstin: entA.gstin },
        entityB: { id: entB.id, code: entB.companyCode, name: entB.name, role: entB.entityRole, gstin: entB.gstin },
        matchMethods: methods,
        a: { ...aSum, ledgerCount: aL.length, ledgers: aL.map((x) => ({ id: x.id, name: x.name, closingNet: x.closingNet, voucherCount: x.voucherCount })) },
        b: { ...bSum, ledgerCount: bL.length, ledgers: bL.map((x) => ({ id: x.id, name: x.name, closingNet: x.closingNet, voucherCount: x.voucherCount })) },
        variance,
        absVariance: Math.abs(variance),
        status,
      };
    });

    pairs.sort((x, y) => {
      const rank = { MISMATCHED: 0, ONE_SIDED: 1, MATCHED: 2, ZERO: 3 };
      return rank[x.status] - rank[y.status] || y.absVariance - x.absVariance;
    });

    const summary = {
      totalPairs: pairs.length,
      matched: pairs.filter((p) => p.status === "MATCHED").length,
      mismatched: pairs.filter((p) => p.status === "MISMATCHED").length,
      oneSided: pairs.filter((p) => p.status === "ONE_SIDED").length,
      zero: pairs.filter((p) => p.status === "ZERO").length,
      totalAbsVariance: Number(pairs.reduce((s, p) => s + p.absVariance, 0).toFixed(2)),
    };

    if (exportCsv || exportXls) {
      const headers = [
        "Status", "Company A", "A Code", "A Ledgers", "A Closing", "A Vch",
        "Company B", "B Code", "B Ledgers", "B Closing", "B Vch",
        "Variance (A+B)", "Match Method",
      ];
      const rowsArr = pairs.map((p) => [
        p.status,
        p.entityA.name, p.entityA.code, p.a.ledgers.map((l) => l.name).join(" | "), fmtDrCr(p.a.closing), p.a.voucherCount,
        p.entityB.name, p.entityB.code, p.b.ledgers.map((l) => l.name).join(" | "), fmtDrCr(p.b.closing), p.b.voucherCount,
        p.variance.toFixed(2), p.matchMethods.join(", "),
      ]);
      if (exportCsv) {
        const csv = "\uFEFF" + [headers.map(csvSafeCell).join(","), ...rowsArr.map((r) => r.map(csvSafeCell).join(","))].join("\n");
        return new NextResponse(csv, {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="Subsidiary_InterCompany_Reco_${from}_to_${to}.csv"`,
            "Cache-Control": "no-store",
          },
        });
      }
      const cell = (v: unknown, style = "") =>
        `<Cell${style ? ` ss:StyleID="${style}"` : ""}><Data ss:Type="String">${xmlEsc(excelSafe(v))}</Data></Cell>`;
      const xml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<?mso-application progid="Excel.Sheet"?>',
        '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">',
        "<Styles>",
        '<Style ss:ID="hdr"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#1E3A5F" ss:Pattern="Solid"/></Style>',
        '<Style ss:ID="MISMATCHED"><Font ss:Bold="1" ss:Color="#991B1B"/><Interior ss:Color="#FEE2E2" ss:Pattern="Solid"/></Style>',
        '<Style ss:ID="ONE_SIDED"><Font ss:Bold="1" ss:Color="#92400E"/><Interior ss:Color="#FEF3C7" ss:Pattern="Solid"/></Style>',
        '<Style ss:ID="MATCHED"><Font ss:Bold="1" ss:Color="#166534"/><Interior ss:Color="#DCFCE7" ss:Pattern="Solid"/></Style>',
        "</Styles>",
        '<Worksheet ss:Name="InterCompany Reco"><Table>',
        `<Row>${cell(`Subsidiary Inter-Company Ledger Reconciliation (${from} to ${to}) — Matched: ${summary.matched} | Mismatched: ${summary.mismatched} | One-Sided: ${summary.oneSided} | Total Abs Diff: Rs.${summary.totalAbsVariance.toLocaleString("en-IN")}`)}</Row>`,
        "<Row></Row>",
        `<Row>${headers.map((h) => cell(h, "hdr")).join("")}</Row>`,
        ...rowsArr.map((r) => `<Row>${r.map((v, i) => cell(v, i === 0 ? String(v) : "")).join("")}</Row>`),
        "</Table></Worksheet></Workbook>",
      ].join("\n");
      return new NextResponse(xml, {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.ms-excel; charset=utf-8",
          "Content-Disposition": `attachment; filename="Subsidiary_InterCompany_Reco_${from}_to_${to}.xls"`,
          "Cache-Control": "no-store",
        },
      });
    }

    return NextResponse.json({
      ok: true,
      mode: "summary",
      period: { from, to },
      entityCount: allEntities.length,
      summary,
      pairs,
    });
  } catch (err) {
    console.error("[intercompany-reco]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Inter-company reconciliation failed" },
      { status: 500 }
    );
  }
}
