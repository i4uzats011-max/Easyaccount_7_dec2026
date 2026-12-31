import "server-only";
import crypto from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  gstinDirectoryCache,
  gstPortalRecords,
  mlModelRegistry,
  vouchers,
} from "@/db";
import { getGstApiContext } from "@/lib/gst-api-usage";
import {
  emptyPortalHubStore,
  parsePortalLedgerBalances,
  type GstMonthlyPortalSnapshot,
  type GstPortalHubStore,
} from "@/lib/gst-portal-hub";
import { normalizeInvKey, toMmYyyy } from "@/lib/gst-recon";
import { recordGstinStatusSnapshot } from "@/lib/gstin-status-history";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENSITIVE_KEY_RE = /(pass|password|secret|api[_-]?key|token|authorization|otp|evc[_-]?otp|cookie)/i;

let snapshotsTableReady = false;
export async function ensureGstPortalSnapshotsTable(): Promise<void> {
  if (snapshotsTableReady) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS gst_portal_api_snapshots (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid REFERENCES tenants(id) ON DELETE SET NULL,
      entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
      gstin text NOT NULL DEFAULT '',
      return_type text NOT NULL DEFAULT '',
      ret_period text NOT NULL DEFAULT '',
      action_name text NOT NULL DEFAULT '',
      api_path text NOT NULL,
      http_method text NOT NULL DEFAULT 'POST',
      http_status integer NOT NULL DEFAULT 0,
      ok boolean NOT NULL DEFAULT false,
      is_test_mode boolean NOT NULL DEFAULT false,
      target_ref text NOT NULL DEFAULT '',
      payload_sha256 text NOT NULL DEFAULT '',
      request_meta_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      response_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      parsed_rows_count integer NOT NULL DEFAULT 0,
      actor_user_id text NOT NULL DEFAULT '',
      actor_email text NOT NULL DEFAULT '',
      source_route text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS idx_gst_snap_created ON gst_portal_api_snapshots (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_gst_snap_tenant_period ON gst_portal_api_snapshots (tenant_id, entity_id, return_type, ret_period, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_gst_snap_gstin ON gst_portal_api_snapshots (gstin, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_gst_snap_sha ON gst_portal_api_snapshots (payload_sha256);
  `);
  snapshotsTableReady = true;
}

export function redactSensitiveFields(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[depth-limit]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.length > 1000 ? `${value.slice(0, 1000)}…` : value;
  }
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactSensitiveFields(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = "[REDACTED]";
    } else if (k === "payload" || k === "pdf_base64" || k === "pdfBase64" || k === "pdf") {
      out[k] = typeof v === "string" ? `[OMITTED_LEN:${v.length}]` : "[REQUEST_PAYLOAD_OMITTED]";
    } else {
      out[k] = redactSensitiveFields(v, depth + 1);
    }
  }
  return out;
}

function inferReturnTypeFromPath(path: string, actionName: string): string {
  const s = `${path} ${actionName}`.toLowerCase();
  if (s.includes("gstr1a")) return "GSTR1A";
  if (s.includes("gstr1")) return "GSTR1";
  if (s.includes("gstr2a")) return "GSTR2A";
  if (s.includes("gstr2b")) return "GSTR2B";
  if (s.includes("gstr3b") && s.includes("ledger")) return "LEDGERS";
  if (s.includes("gstr3b")) return "GSTR3B";
  if (s.includes("ims")) return "IMS";
  if (s.includes("einvoice")) return "EINVOICE";
  if (s.includes("ewaybill")) return "EWAYBILL";
  if (s.includes("notices")) return "NOTICES";
  if (s.includes("ledgers")) return "LEDGERS";
  if (s.includes("challan") || s.includes("pmt09") || s.includes("drc03")) return "PAYMENTS";
  if (s.includes("refund")) return "REFUNDS";
  if (s.includes("udyam")) return "UDYAM";
  if (s.includes("company")) return "MCA";
  if (s.includes("hsn")) return "HSN";
  if (s.includes("pan/")) return "PAN_GSTINS";
  if (s.includes("returns")) return "RETURNS_HISTORY";
  if (s.includes("gstin/")) return "GSTIN_PROFILE";
  return "OTHER";
}

function sanitizeJsonForPostgres(data: unknown): Record<string, unknown> {
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const rec = data as Record<string, unknown>;
    // Avoid duplicating massive multi-MB PDF base64 strings inside JSONB (PDF bytes live in VPS disk + voucher_attachments)
    const cloned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      if ((k === "pdf_base64" || k === "pdfBase64" || k === "pdf") && typeof v === "string" && v.length > 2048) {
        cloned[k] = `[ARCHIVED_IN_VPS_STORAGE:${v.length}_CHARS]`;
      } else {
        cloned[k] = v;
      }
    }
    return cloned;
  }
  return { raw: data ?? null };
}

/**
 * Automatically saves EVERY live GST Portal API response into PostgreSQL
 * `gst_portal_api_snapshots` (full JSONB + SHA-256 + metadata, zero secrets).
 */
export async function saveGstPortalApiSnapshot(input: {
  apiPath: string;
  httpMethod: string;
  httpStatus: number;
  ok: boolean;
  isTestMode: boolean;
  requestBody?: unknown;
  responseData: unknown;
  parsedRowsCount?: number;
}): Promise<string | null> {
  // Never pollute production portal archive with sandbox dummy responses or unreachable 0/5xx noise
  if (input.isTestMode || input.httpStatus <= 0 || input.httpStatus >= 500) return null;
  // Never persist OTP verification payloads or raw secrets
  if (/\/verify$|\/evc-otp$/i.test(input.apiPath) && !input.ok) return null;

  try {
    await ensureGstPortalSnapshotsTable();
    const ctx = getGstApiContext();
    const bodyObj =
      input.requestBody && typeof input.requestBody === "object"
        ? (input.requestBody as Record<string, unknown>)
        : null;

    const tenantId = ctx?.tenantId && UUID_RE.test(ctx.tenantId) ? ctx.tenantId : null;
    const entityId = ctx?.entityId && UUID_RE.test(ctx.entityId) ? ctx.entityId : null;
    const actionName = String(ctx?.action || input.apiPath).slice(0, 80);
    const returnType = String(ctx?.returnType || inferReturnTypeFromPath(input.apiPath, actionName)).slice(0, 32);
    const retPeriod = String(ctx?.retPeriod || bodyObj?.ret_period || bodyObj?.retperiod || "").trim().slice(0, 16);
    const gstinMatch = String(input.apiPath || "").match(/[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]/i);
    const gstin = String(ctx?.gstin || bodyObj?.gstin || gstinMatch?.[0] || "").trim().toUpperCase().slice(0, 20);
    const targetRef = String(ctx?.targetRef || gstin || "").trim().slice(0, 64);

    const safeResp = sanitizeJsonForPostgres(input.responseData);
    const respStr = JSON.stringify(safeResp);
    // Keep PostgreSQL JSONB bounded (<= 8 MB per response)
    const boundedRespStr =
      respStr.length <= 8 * 1024 * 1024
        ? respStr
        : JSON.stringify({ truncated: true, originalBytes: respStr.length, preview: respStr.slice(0, 10000) });
    const sha256 = crypto.createHash("sha256").update(respStr).digest("hex");
    const metaStr = JSON.stringify(redactSensitiveFields(input.requestBody ?? {}));

    const res = await db.execute(sql`
      INSERT INTO gst_portal_api_snapshots (
        tenant_id, entity_id, gstin, return_type, ret_period, action_name,
        api_path, http_method, http_status, ok, is_test_mode, target_ref,
        payload_sha256, request_meta_json, response_json, parsed_rows_count,
        actor_user_id, actor_email, source_route
      ) VALUES (
        ${tenantId ? sql`${tenantId}::uuid` : sql`NULL`},
        ${entityId ? sql`${entityId}::uuid` : sql`NULL`},
        ${gstin}, ${returnType}, ${retPeriod}, ${actionName},
        ${String(input.apiPath || "").slice(0, 220)},
        ${String(input.httpMethod || "POST").toUpperCase().slice(0, 10)},
        ${Math.max(0, Math.round(input.httpStatus || 0))},
        ${Boolean(input.ok)},
        false,
        ${targetRef},
        ${sha256},
        ${metaStr}::jsonb,
        ${boundedRespStr}::jsonb,
        ${Math.max(0, Math.round(input.parsedRowsCount || 0))},
        ${String(ctx?.userId || "").slice(0, 128)},
        ${String(ctx?.userEmail || "").slice(0, 160)},
        ${String(ctx?.sourceRoute || "").slice(0, 80)}
      )
      RETURNING id
    `);
    const rows = Array.isArray(res) ? res : (res as { rows?: Array<{ id?: string }> })?.rows ?? [];
    return rows[0]?.id ? String(rows[0].id) : null;
  } catch (err) {
    console.warn("[gst-portal-persist] snapshot skipped:", err instanceof Error ? err.message : err);
    return null;
  }
}

export interface PortalInvoiceRow {
  section: string;
  ctin: string;
  partyName: string;
  inum: string;
  idt: string;
  pos: string;
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
  csamt: number;
  val: number;
  boeNo: string;
  portCode: string;
  rchrg?: string;
  isRcm?: boolean;
  imsAction: "ACCEPT" | "REJECT" | "PENDING";
}

/**
 * Shared extractor covering ALL GST portal JSON sections:
 * B2B, B2BA, B2CL, B2CS, EXP, EXPA, CDNR, CDN, CDNRA, ISD, ISDA, IMPG, IMPGSEZ.
 */
export function extractPortalRowsFromPayload(raw: unknown): PortalInvoiceRow[] {
  const out: PortalInvoiceRow[] = [];
  if (!raw || typeof raw !== "object") return out;

  const pushInv = (section: string, ctin: string, partyName: string, inv: Record<string, unknown>) => {
    const boeObj = inv.boe && typeof inv.boe === "object" ? (inv.boe as Record<string, unknown>) : undefined;
    const isImpSec = section === "IMPG" || section === "IMPGSEZ";
    const boeNoRaw = String(
      inv.boenum || inv.benum || inv.boe_no || inv.docnum || boeObj?.boenum || boeObj?.benum || boeObj?.docnum || ""
    ).trim();
    const inum = String(
      inv.inum ||
        inv.nt_num ||
        inv.ntnum ||
        boeNoRaw ||
        inv.invoiceNumber ||
        (section === "B2CS" || section === "B2CSA" ? `${section}-${String(inv.pos || "NA")}-${String(inv.rt ?? "0")}` : "")
    ).trim();
    if (!inum) return;
    const items = Array.isArray(inv.itms) ? (inv.itms as Array<Record<string, unknown>>) : [];
    let txval = Number(inv.txval ?? inv.taxable_value ?? boeObj?.txval ?? 0);
    let iamt = Number(inv.iamt ?? inv.igst ?? boeObj?.iamt ?? boeObj?.igst ?? 0);
    let camt = Number(inv.camt ?? inv.cgst ?? 0);
    let samt = Number(inv.samt ?? inv.sgst ?? 0);
    let csamt = Number(inv.csamt ?? inv.cess ?? boeObj?.csamt ?? boeObj?.cess ?? 0);

    if (items.length > 0 && (txval === 0 || (iamt === 0 && camt === 0 && samt === 0 && csamt === 0))) {
      let iTx = 0, iI = 0, iC = 0, iS = 0, iCs = 0;
      for (const it of items) {
        const det = (it.itm_det as Record<string, unknown> | undefined) || it;
        iTx += Number(det.txval ?? 0);
        iI += Number(det.iamt ?? det.igst ?? 0);
        iC += Number(det.camt ?? det.cgst ?? 0);
        iS += Number(det.samt ?? det.sgst ?? 0);
        iCs += Number(det.csamt ?? det.cess ?? 0);
      }
      if (txval === 0) txval = iTx;
      if (iamt === 0 && camt === 0 && samt === 0 && csamt === 0) {
        iamt = iI;
        camt = iC;
        samt = iS;
        csamt = iCs;
      }
    }

    const computedInvTotal = Number((txval + iamt + camt + samt + csamt).toFixed(2));
    const rawVal = Number(inv.val ?? boeObj?.val ?? 0);
    let val = isImpSec || section === "B2CS" || !Number.isFinite(rawVal) || rawVal === 0 ? computedInvTotal : rawVal;

    // Credit Notes (ntty/typ = "C") carry positive JSON values in GST returns but reduce liability / ITC
    if (["CDNR", "CDNA", "CDNUR", "CDNRA", "CDNURA"].includes(section)) {
      const noteType = String(inv.ntty || inv.typ || "").trim().toUpperCase();
      if (noteType === "C" || noteType === "CREDIT") {
        txval = -Math.abs(txval);
        iamt = -Math.abs(iamt);
        camt = -Math.abs(camt);
        samt = -Math.abs(samt);
        csamt = -Math.abs(csamt);
        val = -Math.abs(val);
      }
    }

    const rawIms = String(inv.imsStatus ?? inv.ims_status ?? inv.action ?? "").toUpperCase();
    const imsAction: "ACCEPT" | "REJECT" | "PENDING" =
      rawIms === "A" || rawIms === "ACCEPT"
        ? "ACCEPT"
        : rawIms === "R" || rawIms === "REJECT"
          ? "REJECT"
          : "PENDING";

    const rawRchrg = String(inv.rchrg ?? inv.rev ?? "").trim().toUpperCase();
    const isRcm = rawRchrg === "Y" || rawRchrg === "YES" || inv.isRcm === true;

    out.push({
      section,
      ctin: (ctin || String(inv.ctin || "")).toUpperCase(),
      partyName:
        partyName ||
        String(
          inv.trdnm ||
            inv.partyName ||
            (isImpSec ? "Customs Import" : section === "B2CS" ? "Unregistered B2CS" : section === "EXP" ? "Export Buyer" : "")
        ),
      inum,
      idt: String(
        inv.idt ||
          inv.nt_dt ||
          inv.dt ||
          inv.boedt ||
          inv.bedt ||
          inv.refdt ||
          inv.recvdt ||
          inv.docdt ||
          boeObj?.boedt ||
          boeObj?.bedt ||
          boeObj?.refdt ||
          ""
      ),
      pos: String(inv.pos || ""),
      txval: Number(txval.toFixed(2)),
      iamt: Number(iamt.toFixed(2)),
      camt: Number(camt.toFixed(2)),
      samt: Number(samt.toFixed(2)),
      csamt: Number(csamt.toFixed(2)),
      val: Number(val.toFixed(2)),
      boeNo: boeNoRaw || (isImpSec ? inum : ""),
      portCode: String(
        inv.portcd ||
          inv.portcode ||
          inv.portCode ||
          inv.port_code ||
          inv.prtcd ||
          boeObj?.portcd ||
          boeObj?.portcode ||
          boeObj?.port_code ||
          ""
      ),
      rchrg: isRcm ? "Y" : "N",
      isRcm,
      imsAction,
    });
  };

  if (Array.isArray(raw)) {
    for (const row of raw) {
      if (row && typeof row === "object") {
        const r = row as Record<string, unknown>;
        pushInv(String(r.section || "B2B").toUpperCase(), String(r.ctin || ""), String(r.partyName || ""), r);
      }
    }
    return out;
  }

  const obj = raw as Record<string, unknown>;
  // Recursively unwrap nested wrappers (e.g. gstinapi.in returns GSTR-2B as { data: { data: { docdata: { b2b, impg, cdnr } } } }!)
  let dataRoot: Record<string, unknown> = obj;
  for (let depth = 0; depth < 5; depth += 1) {
    if (dataRoot.docdata && typeof dataRoot.docdata === "object" && !Array.isArray(dataRoot.docdata)) {
      break;
    }
    if (
      Array.isArray(dataRoot.b2b) ||
      Array.isArray(dataRoot.b2ba) ||
      Array.isArray(dataRoot.b2cl) ||
      Array.isArray(dataRoot.b2cla) ||
      Array.isArray(dataRoot.b2cs) ||
      Array.isArray(dataRoot.b2csa) ||
      Array.isArray(dataRoot.cdnr) ||
      Array.isArray(dataRoot.cdn) ||
      Array.isArray(dataRoot.cdna) ||
      Array.isArray(dataRoot.cdnra) ||
      Array.isArray(dataRoot.cdnur) ||
      Array.isArray(dataRoot.cdnura) ||
      Array.isArray(dataRoot.impg) ||
      Array.isArray(dataRoot.impgsez) ||
      Array.isArray(dataRoot.exp) ||
      Array.isArray(dataRoot.expa) ||
      Array.isArray(dataRoot.isd) ||
      Array.isArray(dataRoot.isda) ||
      Array.isArray(dataRoot.at) ||
      Array.isArray(dataRoot.ata) ||
      Array.isArray(dataRoot.txp) ||
      Array.isArray(dataRoot.txpd) ||
      Array.isArray(dataRoot.txpda) ||
      Array.isArray(dataRoot.tds) ||
      Array.isArray(dataRoot.tdsa) ||
      Array.isArray(dataRoot.tcs) ||
      Boolean(dataRoot.ecom) ||
      Boolean(dataRoot.ecoma) ||
      Boolean(dataRoot.supeco) ||
      Boolean(dataRoot.supecoa) ||
      Boolean(dataRoot.nil)
    ) {
      break;
    }
    const nextGsp = dataRoot.gspResponse;
    const nextData = dataRoot.data;
    if (nextGsp && typeof nextGsp === "object" && !Array.isArray(nextGsp)) {
      dataRoot = nextGsp as Record<string, unknown>;
    } else if (nextData && typeof nextData === "object" && !Array.isArray(nextData)) {
      dataRoot = nextData as Record<string, unknown>;
    } else {
      break;
    }
  }
  const docdata =
    dataRoot.docdata && typeof dataRoot.docdata === "object" && !Array.isArray(dataRoot.docdata)
      ? (dataRoot.docdata as Record<string, unknown>)
      : dataRoot;

  for (const secKey of ["b2b", "b2ba", "cdnr", "cdn", "cdna", "cdnra", "isd", "isda"] as const) {
    const groups = docdata[secKey];
    if (!Array.isArray(groups)) continue;
    const normSec =
      secKey === "cdna" || secKey === "cdnra"
        ? "CDNA"
        : secKey.startsWith("cdn")
          ? "CDNR"
          : secKey === "isda"
            ? "ISD"
            : secKey.startsWith("isd")
              ? "ISD"
              : secKey.toUpperCase();
    for (const g of groups as Array<Record<string, unknown>>) {
      if (!g || typeof g !== "object") continue;
      const ctin = String(g.ctin || "");
      const partyName = String(g.trdnm || g.cname || "");
      const list = (g.inv || g.nt || g.doclist || []) as Array<Record<string, unknown>>;
      if (Array.isArray(list)) {
        for (const inv of list) {
          if (inv && typeof inv === "object") pushInv(normSec, ctin, partyName, inv);
        }
      } else if (g.inum || g.nt_num || g.docnum) {
        pushInv(normSec, ctin, partyName, g);
      }
    }
  }

  for (const secKey of ["b2cl", "b2cla", "exp", "expa"] as const) {
    const groups = docdata[secKey];
    if (!Array.isArray(groups)) continue;
    const normSec = secKey === "b2cl" || secKey === "b2cla" ? (secKey === "b2cla" ? "B2CLA" : "B2CL") : "EXP";
    for (const g of groups as Array<Record<string, unknown>>) {
      if (!g || typeof g !== "object") continue;
      const pos = String(g.pos || "");
      const list = Array.isArray(g.inv) ? (g.inv as Array<Record<string, unknown>>) : null;
      if (list) {
        for (const inv of list) {
          if (inv && typeof inv === "object") {
            pushInv(normSec, "", String(inv.trdnm || (normSec === "EXP" ? "Export Buyer" : "B2CL Buyer")), {
              pos,
              ...inv,
            });
          }
        }
      } else {
        pushInv(normSec, "", normSec === "EXP" ? "Export Buyer" : "B2CL Buyer", g);
      }
    }
  }

  for (const b2csKey of ["b2cs", "b2csa"] as const) {
    const b2cs = docdata[b2csKey];
    if (Array.isArray(b2cs)) {
      const sec = b2csKey === "b2csa" ? "B2CSA" : "B2CS";
      for (const row of b2cs as Array<Record<string, unknown>>) {
        if (row && typeof row === "object") pushInv(sec, "", `Unregistered ${sec}`, row);
      }
    }
  }

  // GSTR-1 Table 9B / 9C Unregistered Credit/Debit Notes (CDNUR & CDNURA)
  for (const urKey of ["cdnur", "cdnura"] as const) {
    const cdnur = docdata[urKey];
    if (Array.isArray(cdnur)) {
      const sec = urKey === "cdnura" ? "CDNURA" : "CDNUR";
      for (const row of cdnur as Array<Record<string, unknown>>) {
        if (row && typeof row === "object") pushInv(sec, "", `Unregistered Note (${sec})`, row);
      }
    }
  }

  // GSTR-1 Table 11A / 11B Advances Received (AT / ATA) & Adjusted (TXP / TXPD / TXPA / TXPDA)
  for (const advKey of ["at", "ata", "txp", "txpd", "txpa", "txpda"] as const) {
    const arr = docdata[advKey];
    if (!Array.isArray(arr)) continue;
    const sec = advKey === "at" || advKey === "ata" ? (advKey === "ata" ? "ATA" : "AT") : (advKey === "txpa" || advKey === "txpda" ? "TXPA" : "TXP");
    for (const grp of arr as Array<Record<string, unknown>>) {
      if (!grp || typeof grp !== "object") continue;
      const pos = String(grp.pos || "");
      const itms = Array.isArray(grp.itms) ? (grp.itms as Array<Record<string, unknown>>) : [];
      if (itms.length > 0) {
        itms.forEach((it, idx) => {
          pushInv(sec, "", `Advance ${sec} (POS ${pos || "NA"})`, {
            inum: `${sec}-${pos || "NA"}-${String(it.rt ?? idx)}`,
            pos,
            txval: Number(it.ad_amt ?? it.txval ?? 0),
            iamt: Number(it.iamt ?? 0),
            camt: Number(it.camt ?? 0),
            samt: Number(it.samt ?? 0),
            csamt: Number(it.csamt ?? 0),
          });
        });
      }
    }
  }

  // GSTR-1 Tables 14 & 15 (SUPECO / SUPECOA / ECOM / ECOMA)
  for (const ecoKey of ["supeco", "supecoa", "ecom", "ecoma"] as const) {
    const ecoVal = docdata[ecoKey];
    if (!ecoVal || typeof ecoVal !== "object") continue;
    const sec = ecoKey.endsWith("a") ? "SUPECOA" : "SUPECO";
    if (Array.isArray(ecoVal)) {
      for (const row of ecoVal as Array<Record<string, unknown>>) {
        if (row && typeof row === "object") {
          const ctin = String(row.etin || row.ctin || "");
          pushInv(sec, ctin, String(row.trdnm || `E-Com Operator (${sec})`), {
            inum: String(row.inum || `${sec}-${ctin.slice(0, 8) || "OP"}`),
            txval: Number(row.suppval ?? row.txval ?? 0),
            iamt: Number(row.igst ?? row.iamt ?? 0),
            camt: Number(row.cgst ?? row.camt ?? 0),
            samt: Number(row.sgst ?? row.samt ?? 0),
            csamt: Number(row.cess ?? row.csamt ?? 0),
          });
        }
      }
      continue;
    }
    const ecoObj = ecoVal as Record<string, unknown>;
    for (const subKey of ["clttx", "paytx"] as const) {
      const subArr = ecoObj[subKey];
      if (!Array.isArray(subArr)) continue;
      for (const row of subArr as Array<Record<string, unknown>>) {
        if (!row || typeof row !== "object") continue;
        const ctin = String(row.etin || row.ctin || "");
        pushInv(sec, ctin, `E-Com ${subKey === "clttx" ? "u/s 52" : "u/s 9(5)"}`, {
          inum: `${sec}-${subKey.toUpperCase()}-${ctin.slice(0, 8) || "OP"}`,
          txval: Number(row.suppval ?? row.txval ?? 0),
          iamt: Number(row.igst ?? row.iamt ?? 0),
          camt: Number(row.cgst ?? row.camt ?? 0),
          samt: Number(row.sgst ?? row.samt ?? 0),
          csamt: Number(row.cess ?? row.csamt ?? 0),
        });
      }
    }
    for (const subKey of ["b2b", "urp2b"] as const) {
      const groups = ecoObj[subKey];
      if (!Array.isArray(groups)) continue;
      for (const g of groups as Array<Record<string, unknown>>) {
        if (!g || typeof g !== "object") continue;
        const ctin = String(g.ctin || g.rtin || "");
        const invs = Array.isArray(g.inv) ? (g.inv as Array<Record<string, unknown>>) : [];
        for (const inv of invs) {
          if (inv && typeof inv === "object") pushInv(sec, ctin, String(g.trdnm || `ECO ${subKey.toUpperCase()}`), inv);
        }
      }
    }
    for (const subKey of ["b2c", "urp2c"] as const) {
      const rows = ecoObj[subKey];
      if (!Array.isArray(rows)) continue;
      for (const row of rows as Array<Record<string, unknown>>) {
        if (row && typeof row === "object") pushInv(sec, String(row.etin || ""), `ECO ${subKey.toUpperCase()}`, row);
      }
    }
  }

  // GSTR-1 Table 8 Nil Rated / Exempted / Non-GST Supplies
  const nilObj = docdata.nil && typeof docdata.nil === "object" ? (docdata.nil as Record<string, unknown>) : null;
  const nilInv = nilObj && Array.isArray(nilObj.inv) ? (nilObj.inv as Array<Record<string, unknown>>) : Array.isArray(docdata.nil) ? (docdata.nil as Array<Record<string, unknown>>) : null;
  if (nilInv) {
    for (const row of nilInv) {
      if (!row || typeof row !== "object") continue;
      const sply = String(row.sply_ty || "NIL").trim().toUpperCase();
      const txval = Number(row.nil_amt ?? 0) + Number(row.expt_amt ?? 0) + Number(row.ngsup_amt ?? 0);
      if (txval > 0) {
        pushInv("NIL", "", `Nil/Exempt/Non-GST (${sply})`, {
          inum: `NIL-${sply}`,
          txval,
          iamt: 0,
          camt: 0,
          samt: 0,
          csamt: 0,
          val: txval,
        });
      }
    }
  }

  // GSTR-2A TDS / TDSA / TCS Credit sections
  for (const txKey of ["tds", "tdsa", "tcs"] as const) {
    const arr = docdata[txKey];
    if (!Array.isArray(arr)) continue;
    const sec = txKey === "tcs" ? "TCS" : "TDS";
    for (const row of arr as Array<Record<string, unknown>>) {
      if (!row || typeof row !== "object") continue;
      const ctin = String(row.ctin ?? row.gstin_ded ?? row.gstin_eco ?? row.deductor_gstin ?? "").trim().toUpperCase();
      const txval = Number(row.amt_ded ?? row.txval ?? row.gross_amt ?? row.supR ?? row.amt ?? 0);
      const iamt = Number(row.iamt ?? row.i_amt ?? row.igst ?? 0);
      const camt = Number(row.camt ?? row.c_amt ?? row.cgst ?? 0);
      const samt = Number(row.samt ?? row.s_amt ?? row.sgst ?? 0);
      const csamt = Number(row.csamt ?? row.cs_amt ?? row.cess ?? 0);
      const inum = String(row.inum ?? row.docnum ?? row.cert_no ?? `${sec}-${ctin.slice(0, 6)}-${String(row.m_y ?? row.fp ?? "NA")}`);
      pushInv(sec, ctin, String(row.trdnm ?? row.cname ?? (sec === "TCS" ? "E-Com Operator (TCS)" : "TDS Deductor")), {
        inum,
        idt: String(row.dt ?? row.idt ?? row.ded_dt ?? ""),
        pos: String(row.pos || ""),
        txval,
        iamt,
        camt,
        samt,
        csamt,
        val: txval + iamt + camt + samt + csamt,
      });
    }
  }

  for (const impKey of ["impg", "impgsez"] as const) {
    const arr = docdata[impKey];
    if (!Array.isArray(arr)) continue;
    const sec = impKey.toUpperCase();
    for (const inv of arr as Array<Record<string, unknown>>) {
      if (!inv || typeof inv !== "object") continue;
      const nestedList = Array.isArray(inv.boe)
        ? (inv.boe as Array<Record<string, unknown>>)
        : Array.isArray(inv.impg)
          ? (inv.impg as Array<Record<string, unknown>>)
          : Array.isArray(inv.inv)
            ? (inv.inv as Array<Record<string, unknown>>)
            : null;
      if (nestedList && nestedList.length > 0) {
        const ctin = String(inv.ctin || "");
        const trdnm = String(inv.trdnm || inv.cname || "Customs Import");
        for (const sub of nestedList) {
          if (sub && typeof sub === "object") pushInv(sec, ctin, trdnm, sub);
        }
      } else {
        pushInv(sec, String(inv.ctin || ""), String(inv.trdnm || inv.cname || "Customs Import"), inv);
      }
    }
  }

  return out;
}

export interface Gstr1PortalHsnRow {
  hsn: string;
  desc: string;
  uqc: string;
  qty: number;
  rate: number;
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
  csamt: number;
  bucket: "ALL" | "B2B" | "B2C";
}

export interface Gstr1PortalDocIssueRow {
  docNum: number;
  docType: string;
  fromNo: string;
  toNo: string;
  totalNum: number;
  cancelled: number;
  netIssued: number;
}

export interface Gstr1PortalNilRow {
  splyType: string;
  nilAmt: number;
  exemptAmt: number;
  nonGstAmt: number;
}

export interface Gstr1PortalExtraTables {
  returnType: "GSTR1" | "GSTR1A";
  periodsFound: string[];
  hsnRows: Gstr1PortalHsnRow[];
  docIssueRows: Gstr1PortalDocIssueRow[];
  nilRows: Gstr1PortalNilRow[];
  rawTableKeysFound: string[];
}

const DOC_NATURE_LABELS: Record<number, string> = {
  1: "Invoices for outward supply",
  2: "Invoices for inward supply (RCM)",
  3: "Revised Invoice",
  4: "Debit Note",
  5: "Credit Note",
  6: "Receipt Voucher",
  7: "Payment Voucher",
  8: "Refund Voucher",
  9: "Delivery Challan (Job Work)",
  10: "Delivery Challan (Supply on approval)",
  11: "Delivery Challan (Liquid gas)",
  12: "Delivery Challan (Other)",
};

/**
 * Extracts official GSTR-1 / GSTR-1A extra summary tables (Table 12 HSN, Table 13 Doc Summary,
 * Table 8 Nil/Exempt) from stored PostgreSQL `gst_portal_api_snapshots`.
 */
export async function getGstr1ExtraTablesFromSnapshots(
  tenantId: string,
  entityId: string | null,
  returnType: "GSTR1" | "GSTR1A",
  allowedPeriods?: Set<string> | null
): Promise<Gstr1PortalExtraTables> {
  const empty: Gstr1PortalExtraTables = {
    returnType,
    periodsFound: [],
    hsnRows: [],
    docIssueRows: [],
    nilRows: [],
    rawTableKeysFound: [],
  };
  if (!UUID_RE.test(tenantId) || (entityId && !UUID_RE.test(entityId))) return empty;

  try {
    await ensureGstPortalSnapshotsTable();
    const entCond = entityId ? sql`AND entity_id = ${entityId}::uuid` : sql``;
    const res = await db.execute(sql`
      SELECT ret_period, request_meta_json, response_json, created_at
      FROM gst_portal_api_snapshots
      WHERE tenant_id = ${tenantId}::uuid
        ${entCond}
        AND return_type = ${returnType}
        AND ok = true
        AND is_test_mode = false
      ORDER BY created_at DESC
      LIMIT 2000
    `);
    const rows = Array.isArray(res)
      ? (res as Array<Record<string, unknown>>)
      : (res as { rows?: Array<Record<string, unknown>> })?.rows ?? [];

    const hsnMap = new Map<string, Gstr1PortalHsnRow>();
    const docList: Gstr1PortalDocIssueRow[] = [];
    const nilMap = new Map<string, Gstr1PortalNilRow>();
    const seenPeriods = new Set<string>();
    const seenTables = new Set<string>();
    const consumedPeriodTable = new Set<string>();

    const unwrapRoot = (raw: unknown): Record<string, unknown> => {
      let cur = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      for (let i = 0; i < 4; i += 1) {
        if (
          cur.hsn ||
          cur.hsnsum ||
          cur.hsn_b2b ||
          cur.hsn_b2c ||
          cur.doc_issue ||
          cur.dociss ||
          cur.doc_det ||
          cur.nil ||
          cur.b2b ||
          cur.b2cs ||
          cur.cdnr ||
          cur.exp
        ) {
          break;
        }
        if (cur.data && typeof cur.data === "object" && !Array.isArray(cur.data)) {
          cur = cur.data as Record<string, unknown>;
        } else {
          break;
        }
      }
      return cur;
    };

    for (const r of rows) {
      const rp = String(r.ret_period || "").trim();
      if (allowedPeriods && rp && !allowedPeriods.has(rp)) continue;
      if (rp) seenPeriods.add(rp);
      const rawObj = (r.response_json && typeof r.response_json === "object"
        ? r.response_json
        : {}) as Record<string, unknown>;
      if (rawObj.success === false) continue;

      const meta = (r.request_meta_json && typeof r.request_meta_json === "object"
        ? r.request_meta_json
        : {}) as Record<string, unknown>;
      const rawReqTbl = String(meta.table || "").trim().toLowerCase();
      const reqTbl = rawReqTbl === "hsnsum" ? "hsn" : rawReqTbl === "dociss" ? "doc_issue" : rawReqTbl;
      if (reqTbl) seenTables.add(reqTbl);

      const root = unwrapRoot(r.response_json);
      for (const k of [
        "b2b", "b2ba", "b2cl", "b2cla", "b2cs", "b2csa",
        "cdnr", "cdn", "cdna", "cdnra", "cdnur", "cdnura",
        "exp", "expa", "nil", "hsn", "doc_issue",
        "at", "ata", "txp", "txpd", "txpa", "txpda",
        "supeco", "supecoa", "ecom", "ecoma",
        "impg", "impgsez", "isd", "isda", "tds", "tdsa", "tcs", "amdhist",
      ]) {
        if (root[k] !== undefined && root[k] !== null) seenTables.add(k);
      }
      if (root.hsnsum || root.hsn_b2b || root.hsn_b2c) seenTables.add("hsn");
      if (root.dociss || root.doc_det) seenTables.add("doc_issue");

      // Deduplicate by (ret_period, table) using newest snapshot first
      const hsnKey = `${rp}:hsn`;
      const rawHsnNode =
        root.hsn && typeof root.hsn === "object"
          ? (root.hsn as Record<string, unknown>)
          : root.hsnsum && typeof root.hsnsum === "object"
            ? (root.hsnsum as Record<string, unknown>)
            : root.hsn_b2b || root.hsn_b2c || (reqTbl === "hsn" && Array.isArray(root.data))
              ? root
              : null;
      if (!consumedPeriodTable.has(hsnKey) && rawHsnNode) {
        const hsnObj = rawHsnNode;
        const lists: Array<{ bucket: "ALL" | "B2B" | "B2C"; arr: Array<Record<string, unknown>> }> = [];
        if (Array.isArray(hsnObj.data)) lists.push({ bucket: "ALL", arr: hsnObj.data as Array<Record<string, unknown>> });
        if (Array.isArray(hsnObj.hsn_b2b)) lists.push({ bucket: "B2B", arr: hsnObj.hsn_b2b as Array<Record<string, unknown>> });
        if (Array.isArray(hsnObj.hsn_b2c)) lists.push({ bucket: "B2C", arr: hsnObj.hsn_b2c as Array<Record<string, unknown>> });
        if (lists.length > 0) {
          consumedPeriodTable.add(hsnKey);
          seenTables.add("hsn");
          for (const lst of lists) {
            for (const it of lst.arr) {
              const hsn = String(it.hsn_sc ?? it.hsn ?? "").trim();
              if (!hsn) continue;
              const uqc = String(it.uqc || "OTH").trim().toUpperCase();
              const rate = n2(it.rt ?? 0);
              const k = `${hsn}|${uqc}|${rate}|${lst.bucket}`;
              const prev = hsnMap.get(k) ?? {
                hsn,
                desc: String(it.desc || "").trim(),
                uqc,
                qty: 0,
                rate,
                txval: 0,
                iamt: 0,
                camt: 0,
                samt: 0,
                csamt: 0,
                bucket: lst.bucket,
              };
              prev.qty = n2(prev.qty + n2(it.qty));
              prev.txval = n2(prev.txval + n2(it.txval));
              prev.iamt = n2(prev.iamt + n2(it.iamt));
              prev.camt = n2(prev.camt + n2(it.camt));
              prev.samt = n2(prev.samt + n2(it.samt));
              prev.csamt = n2(prev.csamt + n2(it.csamt));
              hsnMap.set(k, prev);
            }
          }
        }
      }

      const docKey = `${rp}:doc_issue`;
      const rawDocNode =
        root.doc_issue && typeof root.doc_issue === "object"
          ? (root.doc_issue as Record<string, unknown>)
          : root.dociss && typeof root.dociss === "object"
            ? (root.dociss as Record<string, unknown>)
            : Array.isArray(root.doc_det)
              ? root
              : null;
      if (!consumedPeriodTable.has(docKey) && rawDocNode) {
        const docObj = rawDocNode;
        const dets = Array.isArray(docObj.doc_det) ? (docObj.doc_det as Array<Record<string, unknown>>) : [];
        if (dets.length > 0) {
          consumedPeriodTable.add(docKey);
          seenTables.add("doc_issue");
          for (const d of dets) {
            const dNum = Number(d.doc_num || 0);
            const docs = Array.isArray(d.docs) ? (d.docs as Array<Record<string, unknown>>) : [];
            for (const x of docs) {
              docList.push({
                docNum: dNum,
                docType: DOC_NATURE_LABELS[dNum] || `Document #${dNum}`,
                fromNo: String(x.from || ""),
                toNo: String(x.to || ""),
                totalNum: Number(x.totnum || 0),
                cancelled: Number(x.cancel || 0),
                netIssued: Number(x.net_issue || 0),
              });
            }
          }
        }
      }

      const nilKey = `${rp}:nil`;
      if (!consumedPeriodTable.has(nilKey) && root.nil && typeof root.nil === "object") {
        const nilObj = root.nil as Record<string, unknown>;
        const invArr = Array.isArray(nilObj.inv) ? (nilObj.inv as Array<Record<string, unknown>>) : [];
        if (invArr.length > 0) {
          consumedPeriodTable.add(nilKey);
          for (const x of invArr) {
            const sply = String(x.sply_ty || "NIL").trim().toUpperCase();
            const cur = nilMap.get(sply) ?? { splyType: sply, nilAmt: 0, exemptAmt: 0, nonGstAmt: 0 };
            cur.nilAmt = n2(cur.nilAmt + n2(x.nil_amt));
            cur.exemptAmt = n2(cur.exemptAmt + n2(x.expt_amt));
            cur.nonGstAmt = n2(cur.nonGstAmt + n2(x.ngsup_amt));
            nilMap.set(sply, cur);
          }
        }
      }
    }

    return {
      returnType,
      periodsFound: Array.from(seenPeriods).sort(),
      hsnRows: Array.from(hsnMap.values()).sort((a, b) => b.txval - a.txval),
      docIssueRows: docList,
      nilRows: Array.from(nilMap.values()),
      rawTableKeysFound: Array.from(seenTables).sort(),
    };
  } catch {
    return empty;
  }
}

export interface Gstr3bFiledSummaryRow {
  retPeriod: string;
  fetchedAt: string;
  sha256: string;
  outwardTaxable: number;
  outwardIgst: number;
  outwardCgst: number;
  outwardSgst: number;
  outwardCess: number;
  outwardTaxTotal: number;
  rcmTaxTotal: number;
  itcAvlImpgIgst: number;
  itcAvlOtherTotal: number;
  itcRevTotal: number;
  itcNetIgst: number;
  itcNetCgst: number;
  itcNetSgst: number;
  itcNetCess: number;
  itcNetTotal: number;
  taxPayableIgst: number;
  taxPayableCgst: number;
  taxPayableSgst: number;
  taxPaidItcTotal: number;
  taxPaidCashTotal: number;
}

function n2(v: unknown): number {
  const num = Number(v ?? 0);
  return Number.isFinite(num) ? Number(num.toFixed(2)) : 0;
}

/**
 * Loads the latest SHA-256 verified filed GSTR-3B summary snapshot per month from PostgreSQL.
 */
export async function getLatestGstr3bSummaries(
  tenantId: string,
  entityId: string | null
): Promise<Gstr3bFiledSummaryRow[]> {
  if (!UUID_RE.test(tenantId)) return [];
  if (entityId && !UUID_RE.test(entityId)) return [];
  try {
    await ensureGstPortalSnapshotsTable();
    const entCond = entityId ? sql`AND entity_id = ${entityId}::uuid` : sql``;
    const res = await db.execute(sql`
      SELECT DISTINCT ON (ret_period)
        ret_period, payload_sha256, created_at, response_json
      FROM gst_portal_api_snapshots
      WHERE tenant_id = ${tenantId}::uuid
        ${entCond}
        AND return_type = 'GSTR3B'
        AND ok = true
        AND http_status = 200
        AND is_test_mode = false
        AND ret_period ~ '^(0[1-9]|1[0-2])[0-9]{4}$'
      ORDER BY ret_period, created_at DESC
    `);
    const rows = Array.isArray(res)
      ? (res as Array<Record<string, unknown>>)
      : (res as { rows?: Array<Record<string, unknown>> })?.rows ?? [];

    const out: Gstr3bFiledSummaryRow[] = [];
    for (const r of rows) {
      const rp = String(r.ret_period || "").trim();
      const raw = (r.response_json && typeof r.response_json === "object"
        ? r.response_json
        : {}) as Record<string, unknown>;
      const dataObj = (raw.data && typeof raw.data === "object"
        ? raw.data
        : raw) as Record<string, unknown>;
      const sup = (dataObj.sup_details && typeof dataObj.sup_details === "object"
        ? dataObj.sup_details
        : {}) as Record<string, Record<string, unknown>>;
      const osup = sup.osup_det || {};
      const osupZero = sup.osup_zero || {};
      const isupRev = sup.isup_rev || {};
      const itcElg = (dataObj.itc_elg && typeof dataObj.itc_elg === "object"
        ? dataObj.itc_elg
        : {}) as Record<string, unknown>;
      const itcAvl = Array.isArray(itcElg.itc_avl)
        ? (itcElg.itc_avl as Array<Record<string, unknown>>)
        : [];
      const itcRevArr = Array.isArray(itcElg.itc_rev)
        ? (itcElg.itc_rev as Array<Record<string, unknown>>)
        : [];
      const itcRevSum = itcRevArr.reduce(
        (s, x) => s + n2(x?.iamt) + n2(x?.camt) + n2(x?.samt) + n2(x?.csamt),
        0
      );
      const itcNet = (itcElg.itc_net && typeof itcElg.itc_net === "object"
        ? itcElg.itc_net
        : {}) as Record<string, unknown>;
      const txPmt = (dataObj.tx_pmt && typeof dataObj.tx_pmt === "object"
        ? dataObj.tx_pmt
        : {}) as Record<string, unknown>;
      const netPayArr = Array.isArray(txPmt.net_tax_pay)
        ? (txPmt.net_tax_pay as Array<Record<string, Record<string, unknown>>>)
        : [];
      const pditc = (txPmt.pditc && typeof txPmt.pditc === "object"
        ? txPmt.pditc
        : {}) as Record<string, unknown>;
      const pdcash = Array.isArray(txPmt.pdcash)
        ? (txPmt.pdcash as Array<Record<string, Record<string, unknown>>>)
        : [];

      const impgItem = itcAvl.find((x) => String(x?.ty || "").toUpperCase() === "IMPG");
      const othItem = itcAvl.find((x) => String(x?.ty || "").toUpperCase() === "OTH");
      const payRow = netPayArr[0] || {};
      const cashSum = pdcash.reduce(
        (s, p) =>
          s + n2(p?.igst?.tx) + n2(p?.cgst?.tx) + n2(p?.sgst?.tx) + n2(p?.cess?.tx),
        0
      );
      const itcPaidSum =
        n2(pditc.i_pdi) +
        n2(pditc.i_pdc) +
        n2(pditc.i_pds) +
        n2(pditc.c_pdi) +
        n2(pditc.c_pdc) +
        n2(pditc.s_pdi) +
        n2(pditc.s_pds) +
        n2(pditc.cs_pdcs);

      const outwardIgst = n2(osup.iamt) + n2(osupZero.iamt);
      const outwardCgst = n2(osup.camt);
      const outwardSgst = n2(osup.samt);
      const outwardCess = n2(osup.csamt) + n2(osupZero.csamt);

      out.push({
        retPeriod: rp,
        fetchedAt: String(r.created_at || ""),
        sha256: String(r.payload_sha256 || "").slice(0, 16),
        outwardTaxable: n2(n2(osup.txval) + n2(osupZero.txval)),
        outwardIgst,
        outwardCgst,
        outwardSgst,
        outwardCess,
        outwardTaxTotal: n2(outwardIgst + outwardCgst + outwardSgst + outwardCess),
        rcmTaxTotal: n2(n2(isupRev.iamt) + n2(isupRev.camt) + n2(isupRev.samt) + n2(isupRev.csamt)),
        itcAvlImpgIgst: n2(impgItem?.iamt),
        itcAvlOtherTotal: n2(n2(othItem?.iamt) + n2(othItem?.camt) + n2(othItem?.samt) + n2(othItem?.csamt)),
        itcRevTotal: n2(itcRevSum),
        itcNetIgst: n2(itcNet.iamt),
        itcNetCgst: n2(itcNet.camt),
        itcNetSgst: n2(itcNet.samt),
        itcNetCess: n2(itcNet.csamt),
        itcNetTotal: n2(n2(itcNet.iamt) + n2(itcNet.camt) + n2(itcNet.samt) + n2(itcNet.csamt)),
        taxPayableIgst: n2(payRow.igst?.tx),
        taxPayableCgst: n2(payRow.cgst?.tx),
        taxPayableSgst: n2(payRow.sgst?.tx),
        taxPaidItcTotal: n2(itcPaidSum),
        taxPaidCashTotal: n2(cashSum),
      });
    }

    return out.sort((a, b) => {
      const ka = Number(a.retPeriod.slice(2, 6)) * 12 + Number(a.retPeriod.slice(0, 2));
      const kb = Number(b.retPeriod.slice(2, 6)) * 12 + Number(b.retPeriod.slice(0, 2));
      return kb - ka;
    });
  } catch {
    return [];
  }
}

/**
 * Returns verified static return periods (`GSTR1`, `GSTR2B`, `GSTR3B`) already stored
 * intact in PostgreSQL so paid live GSP API calls are skipped automatically.
 * (`GSTR2A` is dynamic and intentionally NOT cached as static.)
 */
export const REQUIRED_GSTR1_TABLES = [
  "b2b",
  "b2ba",
  "b2cl",
  "b2cs",
  "cdnr",
  "cdnur",
  "exp",
  "nil",
  "hsnsum",
  "dociss",
  "at",
  "txp",
] as const;

export async function getVerifiedStaticPortalCacheMap(
  tenantId: string,
  entityId: string | null
): Promise<{ GSTR1: string[]; GSTR2B: string[]; GSTR3B: string[] }> {
  const empty = { GSTR1: [] as string[], GSTR2B: [] as string[], GSTR3B: [] as string[] };
  if (!UUID_RE.test(tenantId)) return empty;
  if (entityId && !UUID_RE.test(entityId)) return empty;

  await ensureGstPortalSnapshotsTable();
  const entCond = entityId ? sql`AND entity_id = ${entityId}::uuid` : sql``;

  const [recRes, snapRes, g1TblRes, g3bSnapRes] = await Promise.all([
    db.execute(sql`
      SELECT return_type, ret_period, COUNT(*)::int AS cnt
      FROM gst_portal_records
      WHERE tenant_id = ${tenantId}::uuid
        ${entCond}
        AND return_type IN ('GSTR1', 'GSTR2B')
        AND ret_period ~ '^(0[1-9]|1[0-2])[0-9]{4}$'
      GROUP BY 1, 2
      HAVING COUNT(*) > 0
    `),
    db.execute(sql`
      SELECT DISTINCT return_type, ret_period
      FROM gst_portal_api_snapshots
      WHERE tenant_id = ${tenantId}::uuid
        ${entCond}
        AND ok = true
        AND http_status = 200
        AND is_test_mode = false
        AND LENGTH(COALESCE(payload_sha256, '')) = 64
        AND return_type IN ('GSTR2B')
        AND ret_period ~ '^(0[1-9]|1[0-2])[0-9]{4}$'
    `),
    // All-or-nothing completeness check for GSTR-1: period is cached ONLY when ALL 12 official tables
    // (incl. hsnsum & dociss) have a valid GSP answer (ok=true OR official RET11416/empty-records response).
    db.execute(sql`
      SELECT
        ret_period,
        LOWER(COALESCE(request_meta_json->>'table', '')) AS tbl,
        BOOL_OR(
          (ok = true AND http_status = 200 AND LENGTH(COALESCE(payload_sha256, '')) = 64)
          OR (COALESCE(response_json->>'error_code', '') = 'RET11416')
          OR (COALESCE(response_json->>'empty', '') = 'true')
        ) AS answered
      FROM gst_portal_api_snapshots
      WHERE tenant_id = ${tenantId}::uuid
        ${entCond}
        AND return_type = 'GSTR1'
        AND is_test_mode = false
        AND ret_period ~ '^(0[1-9]|1[0-2])[0-9]{4}$'
      GROUP BY 1, 2
    `),
    // Strict completeness check for GSTR-3B: requires sup_details, itc_elg, AND tx_pmt in verified snapshot.
    db.execute(sql`
      SELECT DISTINCT ret_period
      FROM gst_portal_api_snapshots
      WHERE tenant_id = ${tenantId}::uuid
        ${entCond}
        AND return_type = 'GSTR3B'
        AND ok = true
        AND http_status = 200
        AND is_test_mode = false
        AND LENGTH(COALESCE(payload_sha256, '')) = 64
        AND ret_period ~ '^(0[1-9]|1[0-2])[0-9]{4}$'
        AND (
          (response_json->'data' ? 'sup_details' AND response_json->'data' ? 'itc_elg' AND response_json->'data' ? 'tx_pmt')
          OR (response_json ? 'sup_details' AND response_json ? 'itc_elg' AND response_json ? 'tx_pmt')
        )
    `),
  ]);

  const rowsOfLocal = (r: unknown): Array<Record<string, unknown>> =>
    Array.isArray(r) ? (r as Array<Record<string, unknown>>) : (r as { rows?: Array<Record<string, unknown>> })?.rows ?? [];

  const recSet = {
    GSTR1: new Set<string>(),
    GSTR2B: new Set<string>(),
  };
  for (const row of rowsOfLocal(recRes)) {
    const rt = String(row.return_type || "").toUpperCase();
    const rp = String(row.ret_period || "").trim();
    if (rt === "GSTR1" && rp) recSet.GSTR1.add(rp);
    if (rt === "GSTR2B" && rp) recSet.GSTR2B.add(rp);
  }

  // Track which canonical GSTR-1 tables have a valid answer per period
  const g1TablesByPeriod = new Map<string, Set<string>>();
  for (const row of rowsOfLocal(g1TblRes)) {
    if (!row.answered) continue;
    const rp = String(row.ret_period || "").trim();
    const rawTbl = String(row.tbl || "").trim().toLowerCase();
    if (!rp || !rawTbl) continue;
    const canon = rawTbl === "hsn" ? "hsnsum" : rawTbl === "doc_issue" ? "dociss" : rawTbl;
    const set = g1TablesByPeriod.get(rp) ?? new Set<string>();
    set.add(canon);
    g1TablesByPeriod.set(rp, set);
  }

  const outSets = {
    GSTR1: new Set<string>(),
    GSTR2B: new Set<string>(),
    GSTR3B: new Set<string>(),
  };

  // GSTR-1 is ONLY locked when ALL 12 required tables (including hsnsum & dociss) are answered!
  // If even 1 table is missing/failed (like HTTP 400), period stays UNLOCKED so next Sync re-fetches full GSTR-1!
  for (const [rp, answeredSet] of g1TablesByPeriod.entries()) {
    const allComplete = REQUIRED_GSTR1_TABLES.every((t) => answeredSet.has(t));
    if (allComplete) outSets.GSTR1.add(rp);
  }

  // GSTR-2B requires BOTH verified 200 SHA-256 snapshot AND parsed invoice rows in DB
  for (const row of rowsOfLocal(snapRes)) {
    const rt = String(row.return_type || "").toUpperCase();
    const rp = String(row.ret_period || "").trim();
    if (rt === "GSTR2B" && rp && recSet.GSTR2B.has(rp)) outSets.GSTR2B.add(rp);
  }

  for (const row of rowsOfLocal(g3bSnapRes)) {
    const rp = String(row.ret_period || "").trim();
    if (rp) outSets.GSTR3B.add(rp);
  }

  return {
    GSTR1: Array.from(outSets.GSTR1).sort(),
    GSTR2B: Array.from(outSets.GSTR2B).sort(),
    GSTR3B: Array.from(outSets.GSTR3B).sort(),
  };
}

/**
 * Automatically normalizes and saves fetched GST Portal return invoices into
 * `gst_portal_records` (both `raw_json` AND `raw_jsonb`) and updates matching
 * `vouchers.gst_recon_status` / `gst_portal_period`.
 */
export async function persistPortalReturnRowsToDb(params: {
  tenantId: string;
  entityId: string;
  returnType: "GSTR1" | "GSTR1A" | "GSTR2A" | "GSTR2B" | "IMS";
  retPeriod: string;
  payload: unknown;
  replaceMode: "PERIOD" | "SECTIONS";
  onlySections?: string[];
}): Promise<{ persisted: boolean; insertedCount: number; matchedCount: number; sections: string[] }> {
  if (!UUID_RE.test(params.tenantId) || !UUID_RE.test(params.entityId)) {
    return { persisted: false, insertedCount: 0, matchedCount: 0, sections: [] };
  }
  const retPeriod = /^(0[1-9]|1[0-2])\d{4}$/.test(params.retPeriod)
    ? params.retPeriod
    : toMmYyyy(new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10));

  const extracted = extractPortalRowsFromPayload(params.payload).slice(0, 5000);
  const sectionSet = new Set(extracted.map((r) => r.section));
  if (params.onlySections) {
    for (const s of params.onlySections) {
      if (s) sectionSet.add(s.toUpperCase());
    }
  }
  const sections = Array.from(sectionSet);

  if (extracted.length === 0 && params.replaceMode === "SECTIONS") {
    return { persisted: true, insertedCount: 0, matchedCount: 0, sections };
  }

  const [bookVouchers, glTaxRes] = await Promise.all([
    db
      .select({
        id: vouchers.id,
        party_gstin: vouchers.party_gstin,
        supplier_invoice_no: vouchers.supplier_invoice_no,
        voucher_number: vouchers.voucher_number,
        bill_of_entry_no: vouchers.bill_of_entry_no,
        is_import: vouchers.is_import,
        assessable_value: vouchers.assessable_value,
        taxable_amount: vouchers.taxable_amount,
        gst_amount: vouchers.gst_amount,
        posting_date: vouchers.posting_date,
      })
      .from(vouchers)
      .where(and(eq(vouchers.tenant_id, params.tenantId), eq(vouchers.entity_id, params.entityId), eq(vouchers.status, "POSTED"))),
    db
      .execute(sql`
        SELECT v.id,
          COALESCE(SUM(CASE WHEN coa.name ~* '\\migst\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|igst\\s*\\d)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0)::text AS igst,
          COALESCE(SUM(CASE WHEN coa.name ~* '\\mcgst\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|cgst\\s*\\d)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0)::text AS cgst,
          COALESCE(SUM(CASE WHEN coa.name ~* '\\m(sgst|utgst)\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|sgst\\s*\\d|utgst\\s*\\d)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0)::text AS sgst,
          COALESCE(SUM(CASE WHEN coa.name ~* '\\mcess\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|cess)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0)::text AS cess,
          COALESCE(SUM(CASE WHEN (coa.account_group IN ('EXPENSE','REVENUE') OR coa.sub_group ~* '(fixed asset|purchase|sales)') AND coa.name !~* 'round\\s*off' AND coa.name !~* '\\m(igst|cgst|sgst|utgst|cess)\\M' THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0)::text AS base_amt
        FROM vouchers v
        INNER JOIN journal_lines jl ON jl.voucher_id = v.id
        INNER JOIN chart_of_accounts coa ON coa.id = jl.account_id
        WHERE v.tenant_id = ${params.tenantId}::uuid
          AND v.entity_id = ${params.entityId}::uuid
          AND v.status = 'POSTED'
          AND COALESCE(v.gst_amount, 0) = 0
          AND v.is_import = false
          AND v.voucher_type IN ('SALES','PURCHASE','CREDIT_NOTE','DEBIT_NOTE','EXPENSE','JOURNAL')
        GROUP BY v.id
        HAVING COALESCE(SUM(CASE WHEN coa.name ~* '\\m(igst|cgst|sgst|utgst|cess)\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|\\m(igst|cgst|sgst|utgst)\\s*\\d)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0) > 0
      `)
      .catch(() => ({ rows: [] })),
  ]);

  const glTaxSplitMap = new Map<string, { taxable: number; taxTotal: number }>();
  const glRows = Array.isArray(glTaxRes)
    ? (glTaxRes as Array<Record<string, unknown>>)
    : (glTaxRes as { rows?: Array<Record<string, unknown>> })?.rows ?? [];
  for (const gr of glRows) {
    const taxTotal = Number(
      (
        Number(gr.igst || 0) +
        Number(gr.cgst || 0) +
        Number(gr.sgst || 0) +
        Number(gr.cess || 0)
      ).toFixed(2)
    );
    if (taxTotal > 0) {
      glTaxSplitMap.set(String(gr.id), {
        taxable: Number(Number(gr.base_amt || 0).toFixed(2)),
        taxTotal,
      });
    }
  }

  let insertedCount = 0;
  let matchedCount = 0;

  await db.transaction(async (tx) => {
    if (params.replaceMode === "PERIOD") {
      // Only wipe existing rows when the new fetch actually contains rows (prevents wiping good cache on empty/rate-limited reply)
      if (extracted.length > 0) {
        await tx
          .delete(gstPortalRecords)
          .where(
            and(
              eq(gstPortalRecords.tenant_id, params.tenantId),
              eq(gstPortalRecords.entity_id, params.entityId),
              eq(gstPortalRecords.return_type, params.returnType),
              eq(gstPortalRecords.ret_period, retPeriod)
            )
          );
      }
    } else if (sections.length > 0 && extracted.length > 0) {
      await tx
        .delete(gstPortalRecords)
        .where(
          and(
            eq(gstPortalRecords.tenant_id, params.tenantId),
            eq(gstPortalRecords.entity_id, params.entityId),
            eq(gstPortalRecords.return_type, params.returnType),
            eq(gstPortalRecords.ret_period, retPeriod),
            inArray(gstPortalRecords.section, sections)
          )
        );
    }

    for (const row of extracted) {
      const match = bookVouchers.find((v) => {
        if ((row.section === "IMPG" || row.section === "IMPGSEZ") && (row.boeNo || row.inum)) {
          return normalizeInvKey(v.bill_of_entry_no) === normalizeInvKey(row.boeNo || row.inum);
        }
        if (!row.ctin || row.ctin.trim().length < 15) return false;
        const ctinMatch = (v.party_gstin || "").trim().toUpperCase() === row.ctin.trim().toUpperCase();
        const isOutwardReturn = params.returnType === "GSTR1" || params.returnType === "GSTR1A";
        const bookInvRef = isOutwardReturn ? v.voucher_number : (v.supplier_invoice_no || v.voucher_number);
        const numMatch = normalizeInvKey(bookInvRef) === normalizeInvKey(row.inum);
        return ctinMatch && numMatch;
      });

      let reconStatus = "PORTAL_ONLY";
      if (match) {
        matchedCount++;
        const isImpRow =
          row.section === "IMPG" || row.section === "IMPGSEZ" || Boolean(match.is_import || match.bill_of_entry_no);
        const glFallback = !isImpRow && Number(match.gst_amount || 0) === 0 ? glTaxSplitMap.get(match.id) : undefined;
        const matchTaxable =
          isImpRow && Number(match.assessable_value || 0) > 0
            ? Number(match.assessable_value)
            : glFallback
              ? glFallback.taxable > 0
                ? glFallback.taxable
                : Math.max(0, Number(match.taxable_amount || 0) - glFallback.taxTotal)
              : Number(match.taxable_amount || 0);
        const matchTax = glFallback ? glFallback.taxTotal : Number(match.gst_amount || 0);
        const diffTaxable = Math.abs(Math.abs(matchTaxable) - Math.abs(row.txval));
        const diffTax = Math.abs(
          Math.abs(matchTax) - Math.abs(row.iamt + row.camt + row.samt + row.csamt)
        );
        const vPeriod = toMmYyyy(match.posting_date);
        reconStatus =
          vPeriod !== retPeriod
            ? "PERIOD_MISMATCH"
            : diffTaxable <= 1 && diffTax <= 1
              ? "RECONCILED"
              : "MISMATCHED";

        await tx
          .update(vouchers)
          .set({ gst_recon_status: reconStatus, gst_portal_period: retPeriod })
          .where(
            and(
              eq(vouchers.id, match.id),
              eq(vouchers.tenant_id, params.tenantId),
              eq(vouchers.entity_id, params.entityId)
            )
          );
      }

      await tx.insert(gstPortalRecords).values({
        tenant_id: params.tenantId,
        entity_id: params.entityId,
        return_type: params.returnType,
        ret_period: retPeriod,
        section: row.section,
        ctin: row.ctin,
        party_name: row.partyName,
        inum: row.inum,
        idt: row.idt,
        pos: row.pos,
        txval: row.txval.toFixed(2),
        iamt: row.iamt.toFixed(2),
        camt: row.camt.toFixed(2),
        samt: row.samt.toFixed(2),
        csamt: row.csamt.toFixed(2),
        val: row.val.toFixed(2),
        boe_no: row.boeNo,
        port_code: row.portCode,
        matched_voucher_id: match?.id ?? null,
        recon_status: reconStatus,
        ims_action: row.imsAction,
        raw_json: JSON.stringify(row),
        raw_jsonb: row as unknown as Record<string, unknown>,
      });
      insertedCount++;
    }
  });

  return { persisted: true, insertedCount, matchedCount, sections };
}

/**
 * Persists live Electronic Cash & Credit Ledger balances into `ml_model_registry`
 * (`gst_portal_hub:${tenantId}:${entityId}`) so Portal Hub never loses fetched balances.
 */
export async function persistLedgerSnapshotToHubDb(params: {
  tenantId: string;
  entityId: string;
  retPeriod: string;
  gspResponse: unknown;
}): Promise<boolean> {
  if (!UUID_RE.test(params.tenantId) || !UUID_RE.test(params.entityId)) return false;
  const parsed = parsePortalLedgerBalances(params.gspResponse);
  if (!parsed) return false;
  const period = String(params.retPeriod || "").replace(/\D/g, "");
  if (!/^(0[1-9]|1[0-2])\d{4}$/.test(period)) return false;

  const key = `gst_portal_hub:${params.tenantId}:${params.entityId}`;
  const nowIso = new Date().toISOString();
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
    const [row] = await tx
      .select({ id: mlModelRegistry.id, version: mlModelRegistry.version, parameters_json: mlModelRegistry.parameters_json })
      .from(mlModelRegistry)
      .where(eq(mlModelRegistry.model_key, key))
      .limit(1);

    let store: GstPortalHubStore = emptyPortalHubStore();
    if (row?.parameters_json) {
      try {
        const p = JSON.parse(row.parameters_json) as Partial<GstPortalHubStore>;
        store = {
          notices: Array.isArray(p.notices) ? p.notices : [],
          challans: Array.isArray(p.challans) ? p.challans : [],
          pmt09Transfers: Array.isArray(p.pmt09Transfers) ? p.pmt09Transfers : [],
          drc03Payments: Array.isArray(p.drc03Payments) ? p.drc03Payments : [],
          refunds: Array.isArray(p.refunds) ? p.refunds : [],
          reversals: Array.isArray(p.reversals) ? p.reversals : [],
          ledgerSnapshots: Array.isArray(p.ledgerSnapshots) ? p.ledgerSnapshots : [],
        };
      } catch {
        store = emptyPortalHubStore();
      }
    }
    const snap: GstMonthlyPortalSnapshot = {
      period,
      credit: {
        igst: parsed.credit.igst,
        cgst: parsed.credit.cgst,
        sgst: parsed.credit.sgst,
        cess: parsed.credit.cess,
      },
      cash: {
        igst: parsed.cash.igst,
        cgst: parsed.cash.cgst,
        sgst: parsed.cash.sgst,
        cess: parsed.cash.cess,
      },
      liability: { igst: parsed.liabilityTotal, cgst: 0, sgst: 0, cess: 0 },
      portalSource: "GSP_API",
      notes: "Auto-saved from live GST Portal API call",
      savedAt: nowIso,
    };
    const snaps = [...(store.ledgerSnapshots ?? [])];
    const idx = snaps.findIndex((s) => s.period === period);
    if (idx >= 0) snaps[idx] = snap;
    else snaps.unshift(snap);
    snaps.sort((a, b) => (b.period.slice(2) + b.period.slice(0, 2)).localeCompare(a.period.slice(2) + a.period.slice(0, 2)));
    store.ledgerSnapshots = snaps.slice(0, 120);
    store.lastGspSyncAt = nowIso;

    if (row) {
      await tx
        .update(mlModelRegistry)
        .set({
          version: Number(row.version || 1) + 1,
          parameters_json: JSON.stringify(store),
          last_tuned_at: new Date(),
        })
        .where(eq(mlModelRegistry.id, row.id));
    } else {
      await tx.insert(mlModelRegistry).values({
        model_key: key,
        version: 1,
        parameters_json: JSON.stringify(store),
        accuracy_score: "1.0000",
        samples_trained: snaps.length,
        last_tuned_at: new Date(),
        tuning_window: "GST_PORTAL_HUB_STATE",
      });
    }
  });
  return true;
}

/**
 * Automatically caches GSTIN complete profile responses into `gstin_directory_cache`.
 */
export async function persistGstinProfileToCacheDb(gstinRaw: string, rawData: unknown): Promise<boolean> {
  const gstin = String(gstinRaw || "").trim().toUpperCase();
  if (!/^[0-9A-Z]{15}$/.test(gstin) || !rawData || typeof rawData !== "object") return false;
  try {
    const rec = rawData as Record<string, unknown>;
    const payload = (rec.data && typeof rec.data === "object" ? rec.data : rec) as Record<string, unknown>;
    const pradr = (payload.pradr && typeof payload.pradr === "object" ? payload.pradr : {}) as Record<string, unknown>;
    const addr =
      typeof pradr.adr === "string"
        ? pradr.adr
        : String(payload.address || payload.fullAddress || payload.principalAddress || "");
    const tradeName = String(payload.tradeNam || payload.trade_name || payload.tradeName || payload.lgnm || payload.legal_name || "").trim();
    const legalName = String(payload.lgnm || payload.legal_name || payload.legalName || tradeName).trim();
    if (!tradeName && !legalName) return false;
    const pincode = (String(payload.pincode || addr.match(/\b[1-9][0-9]{5}\b/)?.[0] || "")).replace(/\D/g, "").slice(0, 6);
    const status = String(payload.sts || payload.status || "Active").trim();
    const taxpayerType = String(payload.dty || payload.taxpayer_type || payload.ctb || "").trim();
    const stateName = String(payload.state || payload.state_name || "").trim();

    await db
      .insert(gstinDirectoryCache)
      .values({
        gstin,
        trade_name: tradeName,
        legal_name: legalName,
        address: addr.trim().slice(0, 500),
        state_code: gstin.slice(0, 2),
        state_name: stateName.slice(0, 80),
        pincode,
        pan: gstin.slice(2, 12),
        status: status.slice(0, 40),
        taxpayer_type: taxpayerType.slice(0, 80),
      })
      .onConflictDoUpdate({
        target: gstinDirectoryCache.gstin,
        set: {
          trade_name: tradeName,
          legal_name: legalName,
          address: addr.trim().slice(0, 500),
          state_code: gstin.slice(0, 2),
          state_name: stateName.slice(0, 80),
          pincode,
          pan: gstin.slice(2, 12),
          status: status.slice(0, 40),
          taxpayer_type: taxpayerType.slice(0, 80),
          updated_at: new Date(),
        },
      });
    await recordGstinStatusSnapshot({
      gstin,
      taxpayerType,
      status,
      effectiveFrom: String(payload.rgdt || "").trim(),
      source: "GSTIN_API",
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Best-effort persistence of live E-Way Bill / E-Invoice IRN details directly onto the voucher
 * immediately after NIC / IRP returns them (protects against browser close / network drop).
 */
export async function persistVoucherEinvoiceOrEwbToDb(params: {
  tenantId: string;
  entityId: string;
  voucherId?: string;
  ewayBillNo?: string;
  ewayDate?: string;
  ewayValidUntil?: string;
  ewayQrPayload?: string;
  irnNo?: string;
  irnAckNo?: string;
  irnAckDate?: string;
  irnSignedQr?: string;
  irnStatus?: string;
  vehicleNo?: string;
  ewayPartBUpdated?: boolean;
}): Promise<boolean> {
  if (!params.voucherId || !UUID_RE.test(params.voucherId) || !UUID_RE.test(params.tenantId) || !UUID_RE.test(params.entityId)) {
    return false;
  }
  const updates: Partial<typeof vouchers.$inferInsert> = {};
  if (params.ewayBillNo) updates.eway_bill_no = params.ewayBillNo.trim().slice(0, 40);
  if (params.ewayDate) updates.eway_date = params.ewayDate.trim().slice(0, 40);
  if (params.ewayValidUntil) updates.eway_valid_until = params.ewayValidUntil.trim().slice(0, 40);
  if (params.ewayQrPayload) updates.eway_qr_payload = params.ewayQrPayload.trim().slice(0, 25000);
  if (params.vehicleNo) updates.vehicle_no = params.vehicleNo.trim().toUpperCase().slice(0, 32);
  if (params.ewayPartBUpdated !== undefined) updates.eway_part_b_updated = params.ewayPartBUpdated;
  if (params.irnNo) updates.irn_no = params.irnNo.trim().slice(0, 80);
  if (params.irnAckNo) updates.irn_ack_no = params.irnAckNo.trim().slice(0, 40);
  if (params.irnAckDate) updates.irn_ack_date = params.irnAckDate.trim().slice(0, 40);
  if (params.irnSignedQr) updates.irn_signed_qr = params.irnSignedQr.trim().slice(0, 250000);
  if (params.irnStatus) updates.irn_status = params.irnStatus.trim().slice(0, 24);
  if (Object.keys(updates).length === 0) return false;
  try {
    await db
      .update(vouchers)
      .set(updates)
      .where(
        and(
          eq(vouchers.id, params.voucherId),
          eq(vouchers.tenant_id, params.tenantId),
          eq(vouchers.entity_id, params.entityId)
        )
      );
    return true;
  } catch {
    return false;
  }
}
