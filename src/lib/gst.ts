import "server-only";

export interface GstinLookupResult {
  ok: boolean;
  gstin: string;
  legalName?: string;
  tradeName?: string;
  status?: string;
  stateCode?: string;
  taxpayerType?: string;
  address?: string;
  raw?: unknown;
  error?: string;
}

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

export function isValidGstinFormat(gstin: string): boolean {
  return GSTIN_REGEX.test(gstin.trim().toUpperCase());
}

const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
const STATE_NAMES: Record<string, string> = {
  "01": "Jammu & Kashmir",
  "07": "Delhi",
  "09": "Uttar Pradesh",
  "19": "West Bengal",
  "24": "Gujarat",
  "27": "Maharashtra",
  "29": "Karnataka",
  "33": "Tamil Nadu",
  "36": "Telangana",
};
const PAN_ENTITY_MAP: Record<string, string> = {
  P: "Individual / Proprietorship",
  C: "Company (Pvt Ltd / Ltd)",
  F: "Partnership Firm / LLP",
  H: "HUF",
  T: "Trust / AOP",
  B: "Body of Individuals",
};

export function validateGstinOrPanZeroToken(rawInput: string) {
  const val = rawInput.trim().toUpperCase();
  if (isValidGstinFormat(val)) {
    const stateCode = val.slice(0, 2);
    const pan = val.slice(2, 12);
    return {
      ok: true,
      mode: "ZERO_TOKEN_GSTIN",
      gstin: val,
      pan,
      stateCode,
      stateName: STATE_NAMES[stateCode] ?? `State ${stateCode}`,
      entityType: PAN_ENTITY_MAP[pan[3]] ?? "Taxpayer",
      portalManualSearchUrl: "https://services.gst.gov.in/services/searchtp",
    };
  }
  if (PAN_REGEX.test(val)) {
    return {
      ok: true,
      mode: "ZERO_TOKEN_PAN",
      pan: val,
      entityType: PAN_ENTITY_MAP[val[3]] ?? "PAN Holder",
      portalManualSearchUrl: "https://services.gst.gov.in/services/searchpan",
    };
  }
  return { ok: false, input: val, error: "Invalid 15-char GSTIN or 10-char PAN format" };
}

function getGstinApiHeaders(customApiKey?: string): Record<string, string> {
  return {
    "x-api-key": customApiKey?.trim() || process.env.GSTIN_API_KEY || "",
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

export async function callGstinApi(
  path: string,
  method: "GET" | "POST" | "DELETE" = "GET",
  body?: unknown,
  customApiKey?: string
) {
  const apiKey = customApiKey?.trim() || process.env.GSTIN_API_KEY;
  if (!apiKey) {
    return { ok: false, status: 500, data: { error: "GSTIN_API_KEY is not configured" } };
  }

  const res = await fetch(`https://www.gstinapi.in${path}`, {
    method,
    headers: getGstinApiHeaders(apiKey),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export async function lookupGstin(rawGstin: string): Promise<GstinLookupResult> {
  const gstin = rawGstin.trim().toUpperCase();
  if (!isValidGstinFormat(gstin)) {
    return {
      ok: false,
      gstin,
      error: "Invalid 15-character GSTIN format",
    };
  }

  try {
    const { ok, status, data } = await callGstinApi(`/v1/gstin/${gstin}`, "GET");
    const rec = (data as Record<string, unknown>) ?? {};
    const payload = (rec.data as Record<string, unknown> | undefined) ?? rec;

    if (!ok) {
      return {
        ok: false,
        gstin,
        stateCode: gstin.slice(0, 2),
        raw: data,
        error:
          (typeof rec.message === "string" && rec.message) ||
          (typeof rec.error === "string" && rec.error) ||
          `gstinapi.in responded with ${status}`,
      };
    }

    return {
      ok: true,
      gstin,
      legalName:
        (payload.lgnm as string) ??
        (payload.legal_name as string) ??
        (payload.legalName as string) ??
        "",
      tradeName:
        (payload.tradeNam as string) ??
        (payload.trade_name as string) ??
        (payload.tradeName as string) ??
        "",
      status: (payload.sts as string) ?? (payload.status as string) ?? "Active",
      stateCode: gstin.slice(0, 2),
      taxpayerType: (payload.dty as string) ?? (payload.taxpayerType as string) ?? "",
      raw: data,
    };
  } catch (err) {
    return {
      ok: false,
      gstin,
      stateCode: gstin.slice(0, 2),
      error: err instanceof Error ? err.message : "Failed to reach gstinapi.in",
    };
  }
}

export function buildNicEwayBillPayload(input: {
  supplyType: "O" | "I"; // O = Outward (Sale), I = Inward (Purchase)
  subSupplyType: string; // 1=Supply, 2=Import, 3=Export, 4=Job Work, 9=SKD/CKD/Lots, etc.
  docType: "INV" | "CHL" | "BIL" | "BOE";
  docNo: string;
  docDate: string; // DD/MM/YYYY
  fromGstin: string;
  fromTrdName: string;
  fromStateCode: number;
  toGstin: string;
  toTrdName: string;
  toStateCode: number;
  transMode: "1" | "2" | "3" | "4"; // 1=Road, 2=Rail, 3=Air, 4=Ship
  transDistance: number;
  vehicleNo?: string;
  vehicleType?: "R" | "O";
  itemName: string;
  hsnCode: number;
  quantity: number;
  unit: string;
  taxableAmount: number;
  gstRate: number;
}) {
  const isInterState = input.fromStateCode !== input.toStateCode;
  const gstAmount = Number(((input.taxableAmount * input.gstRate) / 100).toFixed(2));
  const cgstValue = isInterState ? 0 : Number((gstAmount / 2).toFixed(2));
  const sgstValue = isInterState ? 0 : Number((gstAmount / 2).toFixed(2));
  const igstValue = isInterState ? gstAmount : 0;

  return {
    supplyType: input.supplyType,
    subSupplyType: input.subSupplyType,
    subSupplyDesc: input.subSupplyType === "9" ? "SKD/CKD/Lots" : "",
    docType: input.docType,
    docNo: input.docNo,
    docDate: input.docDate,
    fromGstin: input.fromGstin.toUpperCase(),
    fromTrdName: input.fromTrdName,
    fromAddr1: "Registered Business Address",
    fromPlace: "Mumbai",
    fromPincode: 400001,
    actFromStateCode: input.fromStateCode,
    fromStateCode: input.fromStateCode,
    toGstin: input.toGstin.toUpperCase(),
    toTrdName: input.toTrdName,
    toAddr1: "Recipient Business Address",
    toPlace: "Delhi",
    toPincode: 110001,
    actToStateCode: input.toStateCode,
    toStateCode: input.toStateCode,
    transactionType: 1,
    totalValue: Number(input.taxableAmount.toFixed(2)),
    cgstValue,
    sgstValue,
    igstValue,
    cessValue: 0,
    totInvValue: Number((input.taxableAmount + gstAmount).toFixed(2)),
    transMode: input.transMode,
    transDistance: String(input.transDistance || 50),
    vehicleNo: (input.vehicleNo || "MH01AB1234").toUpperCase(),
    vehicleType: input.vehicleType || "R",
    itemList: [
      {
        productName: input.itemName,
        productDesc: input.itemName,
        hsnCode: input.hsnCode,
        quantity: input.quantity,
        qtyUnit: input.unit || "NOS",
        taxableAmount: Number(input.taxableAmount.toFixed(2)),
        cgstRate: isInterState ? 0 : input.gstRate / 2,
        sgstRate: isInterState ? 0 : input.gstRate / 2,
        igstRate: isInterState ? input.gstRate : 0,
        cessRate: 0,
      },
    ],
  };
}

function splitGstAmounts(gstin: string | null | undefined, partyGstin: string | null | undefined, gstAmt: number) {
  const ownState = (gstin ?? "").slice(0, 2);
  const partyState = (partyGstin ?? "").slice(0, 2);
  const isInterState = Boolean(ownState && partyState && ownState !== partyState);
  const iamt = isInterState ? Number(gstAmt.toFixed(2)) : 0;
  const half = isInterState ? 0 : Number((gstAmt / 2).toFixed(2));
  return { isInterState, pos: partyState || ownState || "27", iamt, camt: half, samt: half, csamt: 0 };
}

/** Build structured GSTR-1, GSTR-2A, GSTR-2B, and GSTR-3B JSON payloads from posted ledger vouchers. */
export function buildGstReturnsPack(input: {
  gstEntities: Array<{ id: string; gstin: string | null }>;
  vouchers: Array<{
    entity_id: string;
    voucher_type: string;
    voucher_number: string;
    posting_date: string;
    party_gstin: string | null;
    taxable_amount: string | number;
    gst_amount: string | number;
    gst_rate?: string | number | null;
    total_amount: string | number;
    hsn_sac?: string | null;
    irn_no: string | null;
    eway_bill_no: string | null;
  }>;
  retPeriod?: string;
}) {
  const fp = input.retPeriod ?? "122026";
  const gstins = input.gstEntities.map((e) => e.gstin).filter((g): g is string => Boolean(g));
  const primaryGstin = gstins[0] ?? "00AAAAA0000A1ZT";
  const entityGstinMap = new Map(input.gstEntities.map((e) => [e.id, e.gstin]));
  const gstEntityIds = new Set(input.gstEntities.map((e) => e.id));

  const gstSales = input.vouchers.filter((v) => v.voucher_type === "SALES" && gstEntityIds.has(v.entity_id));
  const gstPurchases = input.vouchers.filter((v) => v.voucher_type === "PURCHASE" && gstEntityIds.has(v.entity_id));

  const b2bGroup = new Map<string, Array<Record<string, unknown>>>();
  const b2clGroup = new Map<string, Array<Record<string, unknown>>>();
  const b2csMap = new Map<string, { sply_ty: string; pos: string; rt: number; txval: number; iamt: number; camt: number; samt: number; csamt: number }>();
  const hsnMap = new Map<string, { num: number; hsn_sc: string; uqc: string; qty: number; txval: number; iamt: number; camt: number; samt: number; csamt: number }>();

  let totalSalesTaxable = 0;
  let outIamt = 0;
  let outCamt = 0;
  let outSamt = 0;

  for (const v of gstSales) {
    const txval = Number(v.taxable_amount || 0);
    const gstAmt = Number(v.gst_amount || 0);
    const rt = v.gst_rate != null ? Number(v.gst_rate) : txval > 0 ? Math.round((gstAmt / txval) * 100) : 0;
    const val = Number(v.total_amount || txval + gstAmt);
    const ownGstin = entityGstinMap.get(v.entity_id);
    const { isInterState, pos, iamt, camt, samt, csamt } = splitGstAmounts(ownGstin, v.party_gstin, gstAmt);

    totalSalesTaxable += txval;
    outIamt += iamt;
    outCamt += camt;
    outSamt += samt;

    if (v.party_gstin) {
      const invObj = {
        inum: v.voucher_number,
        idt: v.posting_date,
        val,
        pos,
        rchrg: "N",
        inv_typ: "R",
        irn: v.irn_no,
        ewb: v.eway_bill_no,
        itms: [{ num: 1, itm_det: { txval, rt, iamt, camt, samt, csamt } }],
      };
      const arr = b2bGroup.get(v.party_gstin) ?? [];
      arr.push(invObj);
      b2bGroup.set(v.party_gstin, arr);
    } else if (isInterState && val > 100000) {
      const arr = b2clGroup.get(pos) ?? [];
      arr.push({ inum: v.voucher_number, idt: v.posting_date, val, itms: [{ num: 1, itm_det: { txval, rt, iamt, csamt } }] });
      b2clGroup.set(pos, arr);
    } else {
      const sply_ty = isInterState ? "INTER" : "INTRA";
      const k = `${sply_ty}:${pos}:${rt}`;
      const cur = b2csMap.get(k) ?? { sply_ty, pos, rt, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
      cur.txval = Number((cur.txval + txval).toFixed(2));
      cur.iamt = Number((cur.iamt + iamt).toFixed(2));
      cur.camt = Number((cur.camt + camt).toFixed(2));
      cur.samt = Number((cur.samt + samt).toFixed(2));
      b2csMap.set(k, cur);
    }

    const hsnCode = v.hsn_sac || "9983";
    const hCur = hsnMap.get(hsnCode) ?? { num: hsnMap.size + 1, hsn_sc: hsnCode, uqc: "NOS", qty: 0, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
    hCur.qty += 1;
    hCur.txval = Number((hCur.txval + txval).toFixed(2));
    hCur.iamt = Number((hCur.iamt + iamt).toFixed(2));
    hCur.camt = Number((hCur.camt + camt).toFixed(2));
    hCur.samt = Number((hCur.samt + samt).toFixed(2));
    hsnMap.set(hsnCode, hCur);
  }

  const outputTaxTotal = Number((outIamt + outCamt + outSamt).toFixed(2));
  const firstInv = gstSales[0]?.voucher_number ?? "NONE";
  const lastInv = gstSales[gstSales.length - 1]?.voucher_number ?? "NONE";

  const gstr1 = {
    gstin: primaryGstin,
    fp,
    gt: Number(totalSalesTaxable.toFixed(2)),
    cur_gt: Number(totalSalesTaxable.toFixed(2)),
    b2b: Array.from(b2bGroup.entries()).map(([ctin, inv]) => ({ ctin, inv })),
    b2cl: Array.from(b2clGroup.entries()).map(([pos, inv]) => ({ pos, inv })),
    b2cs: Array.from(b2csMap.values()),
    cdnr: [],
    hsn: { data: Array.from(hsnMap.values()) },
    doc_issue: {
      doc_det: [
        {
          doc_num: 1,
          docs: [{ num: 1, from: firstInv, to: lastInv, totnum: gstSales.length, cancel: 0, net_issue: gstSales.length }],
        },
      ],
    },
    gstins,
    b2bInvoices: gstSales.map((v) => ({
      inum: v.voucher_number,
      idt: v.posting_date,
      ctin: v.party_gstin,
      val: Number(v.total_amount),
      txval: Number(v.taxable_amount),
      gst: Number(v.gst_amount),
      irn: v.irn_no,
      ewb: v.eway_bill_no,
    })),
    outputTaxTotal,
    inputTaxCreditTotal: Number(gstPurchases.reduce((s, v) => s + Number(v.gst_amount), 0).toFixed(2)),
  };

  // GSTR-2A & GSTR-2B JSON structures from inward purchase register
  const pur2aGroup = new Map<string, Array<Record<string, unknown>>>();
  let elgTx = 0, elgI = 0, elgC = 0, elgS = 0;
  let inelgCount = 0, inelgI = 0, inelgC = 0, inelgS = 0;

  for (const v of gstPurchases) {
    const txval = Number(v.taxable_amount || 0);
    const gstAmt = Number(v.gst_amount || 0);
    const rt = v.gst_rate != null ? Number(v.gst_rate) : txval > 0 ? Math.round((gstAmt / txval) * 100) : 0;
    const val = Number(v.total_amount || txval + gstAmt);
    const ownGstin = entityGstinMap.get(v.entity_id);
    const { pos, iamt, camt, samt, csamt } = splitGstAmounts(ownGstin, v.party_gstin, gstAmt);

    if (v.party_gstin) {
      elgTx += txval;
      elgI += iamt;
      elgC += camt;
      elgS += samt;
      const arr = pur2aGroup.get(v.party_gstin) ?? [];
      arr.push({ inum: v.voucher_number, idt: v.posting_date, val, pos, rchrg: "N", inv_typ: "R", itms: [{ num: 1, itm_det: { txval, rt, iamt, camt, samt, csamt } }] });
      pur2aGroup.set(v.party_gstin, arr);
    } else {
      inelgCount += 1;
      inelgI += iamt;
      inelgC += camt;
      inelgS += samt;
    }
  }

  const b2b2a = Array.from(pur2aGroup.entries()).map(([ctin, inv]) => ({ ctin, cfs: "Y", inv }));
  const gstr2a = {
    gstin: primaryGstin,
    fp,
    b2b: b2b2a,
    cdn: [],
    isd: [],
    summary: {
      totalInvoices: gstPurchases.length,
      registeredB2BInvoices: gstPurchases.length - inelgCount,
      missingSupplierGstinCount: inelgCount,
      eligibleTaxable: Number(elgTx.toFixed(2)),
      eligibleItcTotal: Number((elgI + elgC + elgS).toFixed(2)),
    },
  };

  const gstr2b = {
    data: {
      gstin: primaryGstin,
      ret_period: fp,
      gen_dt: new Date().toISOString().slice(0, 10),
      docdata: {
        b2b: b2b2a.map((entry) => ({
          ctin: entry.ctin,
          supfildt: new Date().toISOString().slice(0, 10),
          inv: entry.inv,
        })),
        cdnr: [],
      },
      itcsumm: {
        itcelg: {
          nonrevsup: {
            b2b: {
              txval: Number(elgTx.toFixed(2)),
              igst: Number(elgI.toFixed(2)),
              cgst: Number(elgC.toFixed(2)),
              sgst: Number(elgS.toFixed(2)),
              cess: 0,
            },
          },
        },
        itcnelg: {
          nonrevsup: {
            ims_or_missing_gstin_count: inelgCount,
            igst: Number(inelgI.toFixed(2)),
            cgst: Number(inelgC.toFixed(2)),
            sgst: Number(inelgS.toFixed(2)),
            cess: 0,
          },
        },
      },
    },
  };

  const gstr3b = {
    gstin: primaryGstin,
    ret_period: fp,
    sup_details: {
      osup_det: {
        txval: Number(totalSalesTaxable.toFixed(2)),
        iamt: Number(outIamt.toFixed(2)),
        camt: Number(outCamt.toFixed(2)),
        samt: Number(outSamt.toFixed(2)),
        csamt: 0,
      },
      osup_zero: { txval: 0, iamt: 0, csamt: 0 },
      osup_nil_exmp: { txval: 0 },
      isup_rev: { txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 },
      osup_nongst: { txval: 0 },
    },
    itc_elg: {
      itc_avl: [
        { ty: "IMPG", iamt: 0, camt: 0, samt: 0, csamt: 0 },
        { ty: "IMPS", iamt: 0, camt: 0, samt: 0, csamt: 0 },
        { ty: "ISRC", iamt: 0, camt: 0, samt: 0, csamt: 0 },
        { ty: "ISD", iamt: 0, camt: 0, samt: 0, csamt: 0 },
        {
          ty: "OTH",
          iamt: Number(elgI.toFixed(2)),
          camt: Number(elgC.toFixed(2)),
          samt: Number(elgS.toFixed(2)),
          csamt: 0,
        },
      ],
      itc_rev: [{ ty: "RUL", iamt: 0, camt: 0, samt: 0, csamt: 0 }],
      itc_net: {
        iamt: Number(elgI.toFixed(2)),
        camt: Number(elgC.toFixed(2)),
        samt: Number(elgS.toFixed(2)),
        csamt: 0,
      },
      itc_inelg: [
        {
          ty: "OTH",
          iamt: Number(inelgI.toFixed(2)),
          camt: Number(inelgC.toFixed(2)),
          samt: Number(inelgS.toFixed(2)),
          csamt: 0,
        },
      ],
    },
    intr_ltfee: {
      intr_details: { iamt: 0, camt: 0, samt: 0, csamt: 0 },
    },
    tax_payable_summary: {
      outputTax: outputTaxTotal,
      eligibleItc: Number((elgI + elgC + elgS).toFixed(2)),
      netCashPayable: Number(Math.max(0, outputTaxTotal - (elgI + elgC + elgS)).toFixed(2)),
    },
  };

  return { gstr1, gstr2a, gstr2b, gstr3b };
}
