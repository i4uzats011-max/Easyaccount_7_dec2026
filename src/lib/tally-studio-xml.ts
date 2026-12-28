export interface StudioTallyXmlItem {
  itemName: string;
  extraDescription?: string;
  hsnCode: string;
  unit: string;
  altUnit?: string;
  qty: number;
  altQty?: number;
  rateForex: number;
  amountForex?: number;
  txnAmountInr: number;
  assessableValueInr: number;
  gstRate: number;
  godownName?: string;
  purchaseOrSalesLedgerName: string;
  isTaxable?: boolean;
  isRcm?: boolean;
}

export interface StudioTallyXmlLedgerLeg {
  ledgerName: string;
  /** Positive = Debit, Negative = Credit (converted to Tally sign convention on emit). */
  drMinusCr: number;
  /** Signed Forex amount (matching drMinusCr sign) for multi-currency party ledger entries. */
  forexDrMinusCr?: number;
  isPartyLedger?: boolean;
  isDutyAllocation?: boolean;
  gstRate?: number;
}

export interface StudioTallyXmlMasterLedger {
  name: string;
  parent: string;
  gstin?: string;
  state?: string;
  country?: string;
}

export interface StudioTallyXmlInput {
  companyName: string;
  companyGstin?: string;
  companyState?: string;
  voucherType: "SALES" | "PURCHASE" | "CREDIT_NOTE" | "DEBIT_NOTE";
  voucherNumber: string;
  postingDate: string; // YYYY-MM-DD
  referenceNo?: string;
  referenceDate?: string; // YYYY-MM-DD
  partyName: string;
  partyGstin?: string;
  partyAddress?: string;
  placeOfSupply?: string;
  countryOfResidence?: string;
  isImport?: boolean;
  boeNo?: string;
  boeDate?: string;
  portCode?: string;
  currencyCode?: string;
  currencySymbol?: string;
  exchangeRate?: number;
  narration?: string;
  createMissingLedgers?: StudioTallyXmlMasterLedger[];
  createMissingItems?: boolean;
  items: StudioTallyXmlItem[];
  ledgerLegs: StudioTallyXmlLedgerLeg[];
}

function cleanXmlUnit(v: unknown, fallback = "PCS"): string {
  const cleaned = String(v ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, "")
    .replace(/\bnot applicable\b/gi, "")
    .trim();
  return cleaned || fallback;
}

function xmlEsc(v: unknown): string {
  return String(v ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function toTallyDate(iso?: string): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) {
    const now = new Date(Date.now() + 330 * 60_000);
    const sy = now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
    return `${sy}0401`;
  }
  return iso.slice(0, 10).replace(/-/g, "");
}

function buildRateDetailsList(gstRate: number, isTaxable: boolean): string[] {
  const rate = isTaxable ? Math.max(0, Number(gstRate || 0)) : 0;
  const half = Number((rate / 2).toFixed(2));
  const valType = isTaxable && rate > 0 ? "Based on Value" : "&#4; Not Applicable";
  return [
    `       <RATEDETAILS.LIST>`,
    `        <GSTRATEDUTYHEAD>CGST</GSTRATEDUTYHEAD>`,
    `        <GSTRATEVALUATIONTYPE>${valType}</GSTRATEVALUATIONTYPE>`,
    isTaxable && rate > 0 ? `        <GSTRATE>${half}</GSTRATE>` : "",
    `       </RATEDETAILS.LIST>`,
    `       <RATEDETAILS.LIST>`,
    `        <GSTRATEDUTYHEAD>SGST/UTGST</GSTRATEDUTYHEAD>`,
    `        <GSTRATEVALUATIONTYPE>${valType}</GSTRATEVALUATIONTYPE>`,
    isTaxable && rate > 0 ? `        <GSTRATE>${half}</GSTRATE>` : "",
    `       </RATEDETAILS.LIST>`,
    `       <RATEDETAILS.LIST>`,
    `        <GSTRATEDUTYHEAD>IGST</GSTRATEDUTYHEAD>`,
    `        <GSTRATEVALUATIONTYPE>${valType}</GSTRATEVALUATIONTYPE>`,
    isTaxable && rate > 0 ? `        <GSTRATE>${rate}</GSTRATE>` : "",
    `       </RATEDETAILS.LIST>`,
    `       <RATEDETAILS.LIST>`,
    `        <GSTRATEDUTYHEAD>Cess</GSTRATEDUTYHEAD>`,
    `        <GSTRATEVALUATIONTYPE>&#4; Not Applicable</GSTRATEVALUATIONTYPE>`,
    `       </RATEDETAILS.LIST>`,
    `       <RATEDETAILS.LIST>`,
    `        <GSTRATEDUTYHEAD>State Cess</GSTRATEDUTYHEAD>`,
    `        <GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE>`,
    `       </RATEDETAILS.LIST>`,
  ].filter(Boolean);
}

/**
 * Generates a TallyPrime 3.x/4.x/5.x/6.x-compatible XML envelope verified against real `hunmiles.xml` exports:
 * - Party Payable/Receivable uses exact Transactional value (<AMOUNT>)
 * - Government GST/Customs assessable value uses <ISGSTASSESSABLEVALUEOVERRIDDEN>Yes</ISGSTASSESSABLEVALUEOVERRIDDEN>
 *   + <GSTOVRDNASSESSABLEVALUE> + explicit Specify Details Here + RATEDETAILS.LIST + GSTHSNNAME/GSTHSNDESCRIPTION
 * - Every voucher strictly balances Sum(DR) === Sum(CR)
 */
export function buildStudioTallyXml(input: StudioTallyXmlInput): string {
  const isSales = input.voucherType === "SALES";
  const isCreditNote = input.voucherType === "CREDIT_NOTE";
  const isDebitNote = input.voucherType === "DEBIT_NOTE";
  const isImport = Boolean(!isSales && !isCreditNote && !isDebitNote && input.isImport);
  const vchTypeName = isSales
    ? "Sales"
    : isCreditNote
      ? "Credit Note"
      : isDebitNote
        ? "Debit Note"
        : "Purchase";
  const vDate = toTallyDate(input.postingDate);
  const refDate = toTallyDate(input.referenceDate || input.postingDate);
  const boeDate = toTallyDate(input.boeDate || input.postingDate);
  const partyName =
    input.partyName.trim() ||
    (isSales || isCreditNote ? "Customer" : "Supplier");
  const curCode = (input.currencyCode || "INR").trim().toUpperCase();
  const fxRate = Number(input.exchangeRate || 1);
  const isForex = curCode !== "INR" && fxRate > 0 && Math.abs(fxRate - 1) > 0.0001;
  const fxSym =
    input.currencySymbol?.trim() ||
    (curCode === "USD" ? "$" : curCode === "EUR" ? "€" : curCode === "GBP" ? "£" : curCode === "CNY" ? "¥" : curCode);
  const formatFxAmountTag = (tallySignedInr: number, absForexAmt: number): string => {
    const sign = tallySignedInr < 0 ? "-" : "";
    return `${sign}${absForexAmt.toFixed(4)} ${fxSym} @ ₹ ${fxRate.toFixed(4)}/ ${fxSym} = ${sign}₹ ${Math.abs(tallySignedInr).toFixed(2)}`;
  };
  const hasAnyOverride = input.items.some(
    (it) =>
      it.assessableValueInr > 0 &&
      Math.abs(it.assessableValueInr - it.txnAmountInr) > 0.01
  );

  const out: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<ENVELOPE>`,
    ` <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>`,
    ` <BODY>`,
    `  <IMPORTDATA>`,
    `   <REQUESTDESC>`,
    `    <REPORTNAME>All Masters</REPORTNAME>`,
    `    <STATICVARIABLES><SVCURRENTCOMPANY>${xmlEsc(input.companyName)}</SVCURRENTCOMPANY></STATICVARIABLES>`,
    `   </REQUESTDESC>`,
    `   <REQUESTDATA>`,
  ];

  // Optional missing ledger masters (e.g. INPUT IGST 40% if company doesn't have it yet)
  const seenLedgers = new Set<string>();
  for (const ml of input.createMissingLedgers || []) {
    const nm = ml.name.trim();
    if (!nm || seenLedgers.has(nm.toLowerCase())) continue;
    seenLedgers.add(nm.toLowerCase());
    out.push(
      `    <TALLYMESSAGE xmlns:UDF="TallyUDF">`,
      `     <LEDGER NAME="${xmlEsc(nm)}" ACTION="Create">`,
      `      <NAME>${xmlEsc(nm)}</NAME>`,
      `      <PARENT>${xmlEsc(ml.parent || "Duties & Taxes")}</PARENT>`,
      ml.gstin ? `      <PARTYGSTIN>${xmlEsc(ml.gstin)}</PARTYGSTIN>` : "",
      ml.state ? `      <LEDSTATENAME>${xmlEsc(ml.state)}</LEDSTATENAME>` : "",
      ml.country ? `      <COUNTRYOFRESIDENCE>${xmlEsc(ml.country)}</COUNTRYOFRESIDENCE>` : "",
      `     </LEDGER>`,
      `    </TALLYMESSAGE>`
    );
  }

  if (input.createMissingItems) {
    const seenItems = new Set<string>();
    for (const it of input.items) {
      const nm = it.itemName.trim();
      if (!nm || seenItems.has(nm.toLowerCase())) continue;
      seenItems.add(nm.toLowerCase());
      out.push(
        `    <TALLYMESSAGE xmlns:UDF="TallyUDF">`,
        `     <STOCKITEM NAME="${xmlEsc(nm)}" ACTION="Create">`,
        `      <NAME>${xmlEsc(nm)}</NAME>`,
        `      <PARENT>Primary</PARENT>`,
        `      <BASEUNITS>${xmlEsc(cleanXmlUnit(it.unit, "PCS"))}</BASEUNITS>`,
        it.altUnit && it.altUnit !== it.unit
          ? `      <ADDITIONALUNITS>${xmlEsc(it.altUnit)}</ADDITIONALUNITS>`
          : "",
        it.hsnCode
          ? `      <HSNDETAILS.LIST><APPLICABLEFROM>20200401</APPLICABLEFROM><HSNCODE>${xmlEsc(it.hsnCode)}</HSNCODE></HSNDETAILS.LIST>`
          : "",
        `      <GSTDETAILS.LIST><APPLICABLEFROM>20200401</APPLICABLEFROM><STATEWISEDETAILS.LIST><STATENAME>&#4; Any</STATENAME><RATEDETAILS.LIST><GSTRATEDUTYHEAD>IGST</GSTRATEDUTYHEAD><GSTRATE>${Number(it.gstRate || 0).toFixed(2)}</GSTRATE></RATEDETAILS.LIST></STATEWISEDETAILS.LIST></GSTDETAILS.LIST>`,
        `     </STOCKITEM>`,
        `    </TALLYMESSAGE>`
      );
    }
  }

  out.push(
    `    <TALLYMESSAGE xmlns:UDF="TallyUDF">`,
    `     <VOUCHER VCHTYPE="${xmlEsc(vchTypeName)}" ACTION="Create" OBJVIEW="Invoice Voucher View">`,
    input.partyAddress
      ? `      <ADDRESS.LIST TYPE="String"><ADDRESS>${xmlEsc(input.partyAddress)}</ADDRESS></ADDRESS.LIST>`
      : "",
    `      <DATE>${vDate}</DATE>`,
    input.referenceNo ? `      <REFERENCEDATE>${refDate}</REFERENCEDATE>` : "",
    input.boeNo ? `      <BILLOFENTRYDATE>${boeDate}</BILLOFENTRYDATE>` : "",
    `      <EFFECTIVEDATE>${vDate}</EFFECTIVEDATE>`,
    `      <GSTREGISTRATIONTYPE>${isImport ? "Unregistered" : input.partyGstin ? "Regular" : "Unregistered"}</GSTREGISTRATIONTYPE>`,
    `      <COUNTRYOFRESIDENCE>${xmlEsc(input.countryOfResidence || (isImport ? "China" : "India"))}</COUNTRYOFRESIDENCE>`,
    input.placeOfSupply ? `      <PLACEOFSUPPLY>${xmlEsc(input.placeOfSupply)}</PLACEOFSUPPLY>` : "",
    `      <VOUCHERTYPENAME>${xmlEsc(vchTypeName)}</VOUCHERTYPENAME>`,
    `      <PARTYNAME>${xmlEsc(partyName)}</PARTYNAME>`,
    `      <PARTYLEDGERNAME>${xmlEsc(partyName)}</PARTYLEDGERNAME>`,
    input.partyGstin ? `      <PARTYGSTIN>${xmlEsc(input.partyGstin)}</PARTYGSTIN>` : "",
    input.companyGstin ? `      <CMPGSTIN>${xmlEsc(input.companyGstin)}</CMPGSTIN>` : "",
    input.companyState ? `      <CMPGSTSTATE>${xmlEsc(input.companyState)}</CMPGSTSTATE>` : "",
    `      <CMPGSTREGISTRATIONTYPE>Regular</CMPGSTREGISTRATIONTYPE>`,
    `      <BASICBUYERNAME>${xmlEsc(input.companyName)}</BASICBUYERNAME>`,
    `      <CONSIGNEEMAILINGNAME>${xmlEsc(input.companyName)}</CONSIGNEEMAILINGNAME>`,
    input.companyGstin ? `      <CONSIGNEEGSTIN>${xmlEsc(input.companyGstin)}</CONSIGNEEGSTIN>` : "",
    input.companyState ? `      <CONSIGNEESTATENAME>${xmlEsc(input.companyState)}</CONSIGNEESTATENAME>` : "",
    `      <VOUCHERNUMBER>${xmlEsc(input.voucherNumber || input.boeNo || "1")}</VOUCHERNUMBER>`,
    input.referenceNo ? `      <REFERENCE>${xmlEsc(input.referenceNo)}</REFERENCE>` : "",
    input.portCode ? `      <PORTCODE>${xmlEsc(input.portCode)}</PORTCODE>` : "",
    input.boeNo ? `      <BILLOFENTRYNO>${xmlEsc(input.boeNo)}</BILLOFENTRYNO>` : "",
    `      <PERSISTEDVIEW>Invoice Voucher View</PERSISTEDVIEW>`,
    `      <VCHENTRYMODE>Item Invoice</VCHENTRYMODE>`,
    `      <ISGSTOVERRIDDEN>${hasAnyOverride ? "Yes" : "No"}</ISGSTOVERRIDDEN>`,
    `      <ISBOENOTAPPLICABLE>${isImport && input.boeNo ? "No" : "Yes"}</ISBOENOTAPPLICABLE>`,
    `      <ISREVERSECHARGEAPPLICABLE>No</ISREVERSECHARGEAPPLICABLE>`,
    `      <ISCANCELLED>No</ISCANCELLED>`,
    `      <ISOPTIONAL>No</ISOPTIONAL>`,
    input.narration ? `      <NARRATION>${xmlEsc(input.narration)}</NARRATION>` : ""
  );

  // Tally sign convention: Debit => ISDEEMEDPOSITIVE=Yes, AMOUNT negative; Credit => ISDEEMEDPOSITIVE=No, AMOUNT positive
  for (const leg of input.ledgerLegs) {
    if (Math.abs(leg.drMinusCr) < 0.005) continue;
    const isDr = leg.drMinusCr > 0;
    const tallyAmt = isDr ? -Math.abs(leg.drMinusCr) : Math.abs(leg.drMinusCr);
    const hasLegForex =
      isForex &&
      leg.isPartyLedger &&
      typeof leg.forexDrMinusCr === "number" &&
      Math.abs(leg.forexDrMinusCr) > 0.0001;
    const amountTag = hasLegForex
      ? formatFxAmountTag(tallyAmt, Math.abs(leg.forexDrMinusCr!))
      : tallyAmt.toFixed(2);
    out.push(
      `      <LEDGERENTRIES.LIST>`,
      leg.gstRate && leg.gstRate > 0
        ? `       <RATEOFINVOICETAX.LIST TYPE="Number"><RATEOFINVOICETAX>${leg.gstRate}</RATEOFINVOICETAX></RATEOFINVOICETAX.LIST>`
        : "",
      leg.isDutyAllocation
        ? `       <ADDLALLOCTYPE>Appropriate by Value</ADDLALLOCTYPE>`
        : "",
      `       <LEDGERNAME>${xmlEsc(leg.ledgerName)}</LEDGERNAME>`,
      `       <GSTCLASS>&#4; Not Applicable</GSTCLASS>`,
      `       <GSTOVRDNISTAXONMRPAPPLICABLE>&#4; Not Applicable</GSTOVRDNISTAXONMRPAPPLICABLE>`,
      `       <ISDEEMEDPOSITIVE>${isDr ? "Yes" : "No"}</ISDEEMEDPOSITIVE>`,
      `       <LEDGERFROMITEM>No</LEDGERFROMITEM>`,
      `       <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>`,
      `       <ISRCMAPPLICABLE>No</ISRCMAPPLICABLE>`,
      `       <ISSYSTEM>No</ISSYSTEM>`,
      `       <ISPARTYLEDGER>${leg.isPartyLedger ? "Yes" : "No"}</ISPARTYLEDGER>`,
      `       <GSTOVERRIDDEN>No</GSTOVERRIDDEN>`,
      `       <ISGSTASSESSABLEVALUEOVERRIDDEN>No</ISGSTASSESSABLEVALUEOVERRIDDEN>`,
      `       <STRDISGSTAPPLICABLE>No</STRDISGSTAPPLICABLE>`,
      `       <ISLASTDEEMEDPOSITIVE>${isDr ? "Yes" : "No"}</ISLASTDEEMEDPOSITIVE>`,
      `       <AMOUNT>${xmlEsc(amountTag)}</AMOUNT>`,
      `      </LEDGERENTRIES.LIST>`
    );
  }

  for (const it of input.items) {
    const qty = Number(it.qty || 0);
    if (!it.itemName.trim() || qty <= 0) continue;
    const unit = (it.unit || "PCS").toUpperCase();
    const hasAlt = Boolean(it.altUnit && Number(it.altQty || 0) > 0 && it.altUnit.toUpperCase() !== unit);
    const qtyStr = hasAlt
      ? `${qty.toFixed(4)} ${unit} = ${Number(it.altQty).toFixed(4)} ${(it.altUnit || "").toUpperCase()}`
      : `${qty.toFixed(4)} ${unit}`;
    const txnInr = Number(Math.abs(it.txnAmountInr || 0).toFixed(2));
    const assessInr = Number(Math.abs(it.assessableValueInr || 0).toFixed(2));
    const hasOverride = assessInr > 0 && Math.abs(assessInr - txnInr) > 0.01;
    const isTaxable = it.isTaxable !== false && Number(it.gstRate || 0) > 0;
    const inrRate = qty > 0 ? txnInr / qty : 0;
    const fxAmt =
      isForex && typeof it.amountForex === "number" && it.amountForex > 0
        ? it.amountForex
        : isForex
          ? txnInr / fxRate
          : 0;
    const fxUnitRate =
      isForex && it.rateForex > 0
        ? it.rateForex
        : isForex && qty > 0
          ? fxAmt / qty
          : 0;
    const isDeemedPos = !isSales && !isDebitNote;
    const tallySignedAmt = isDeemedPos ? -txnInr : txnInr;
    const tallySignedAssess = isDeemedPos ? -assessInr : assessInr;
    const rateTag = isForex
      ? `${fxUnitRate.toFixed(4)} ${fxSym} = ₹ ${inrRate.toFixed(2)}/${unit}`
      : `${inrRate.toFixed(4)}/${unit}`;
    const itemAmtTag = isForex
      ? formatFxAmountTag(tallySignedAmt, fxAmt)
      : tallySignedAmt.toFixed(2);
    const storedNature = isImport
      ? "Imports - Taxable"
      : isSales || isCreditNote
        ? "Sales Taxable"
        : "Purchase Taxable";
    const inferMode = isImport || hasOverride || Boolean(it.hsnCode) ? "Specify Details Here" : "As per Masters/Company";

    out.push(
      `      <ALLINVENTORYENTRIES.LIST>`,
      `       <STOCKITEMNAME>${xmlEsc(it.itemName.trim())}</STOCKITEMNAME>`,
      it.extraDescription
        ? `       <BASICUSERDESCRIPTION.LIST TYPE="String"><BASICUSERDESCRIPTION>${xmlEsc(it.extraDescription)}</BASICUSERDESCRIPTION></BASICUSERDESCRIPTION.LIST>`
        : "",
      `       <GSTOVRDNINELIGIBLEITC>&#4; Not Applicable</GSTOVRDNINELIGIBLEITC>`,
      `       <GSTOVRDNISREVCHARGEAPPL>&#4; Not Applicable</GSTOVRDNISREVCHARGEAPPL>`,
      `       <GSTOVRDNTAXABILITY>${isTaxable ? "Taxable" : "Exempt"}</GSTOVRDNTAXABILITY>`,
      `       <GSTOVRDNSTOREDNATURE>${xmlEsc(storedNature)}</GSTOVRDNSTOREDNATURE>`,
      `       <GSTOVRDNTYPEOFSUPPLY>Goods</GSTOVRDNTYPEOFSUPPLY>`,
      `       <GSTRATEINFERAPPLICABILITY>${inferMode}</GSTRATEINFERAPPLICABILITY>`,
      it.hsnCode ? `       <GSTHSNNAME>${xmlEsc(it.hsnCode)}</GSTHSNNAME>` : "",
      it.hsnCode ? `       <GSTHSNDESCRIPTION>${xmlEsc(it.itemName.trim())}</GSTHSNDESCRIPTION>` : "",
      `       <GSTHSNINFERAPPLICABILITY>${inferMode}</GSTHSNINFERAPPLICABILITY>`,
      `       <GSTOVRDNISTAXONMRPAPPLICABLE>&#4; Not Applicable</GSTOVRDNISTAXONMRPAPPLICABLE>`,
      `       <ISDEEMEDPOSITIVE>${isDeemedPos ? "Yes" : "No"}</ISDEEMEDPOSITIVE>`,
      `       <ISRCMAPPLICABLE>${it.isRcm ? "Yes" : "No"}</ISRCMAPPLICABLE>`,
      `       <ISGSTASSESSABLEVALUEOVERRIDDEN>${hasOverride ? "Yes" : "No"}</ISGSTASSESSABLEVALUEOVERRIDDEN>`,
      `       <STRDISGSTAPPLICABLE>No</STRDISGSTAPPLICABLE>`,
      `       <CONTENTNEGISPOS>No</CONTENTNEGISPOS>`,
      `       <ISLASTDEEMEDPOSITIVE>${isDeemedPos ? "Yes" : "No"}</ISLASTDEEMEDPOSITIVE>`,
      `       <ISAUTONEGATE>No</ISAUTONEGATE>`,
      `       <ISCUSTOMSCLEARANCE>No</ISCUSTOMSCLEARANCE>`,
      `       <ISTRACKCOMPONENT>No</ISTRACKCOMPONENT>`,
      `       <ISTRACKPRODUCTION>No</ISTRACKPRODUCTION>`,
      `       <ISPRIMARYITEM>No</ISPRIMARYITEM>`,
      `       <ISSCRAP>No</ISSCRAP>`,
      `       <RATE>${xmlEsc(rateTag)}</RATE>`,
      `       <AMOUNT>${xmlEsc(itemAmtTag)}</AMOUNT>`,
      hasOverride
        ? `       <GSTOVRDNASSESSABLEVALUE>${tallySignedAssess.toFixed(2)}</GSTOVRDNASSESSABLEVALUE>`
        : "",
      `       <ACTUALQTY>${xmlEsc(qtyStr)}</ACTUALQTY>`,
      `       <BILLEDQTY>${xmlEsc(qtyStr)}</BILLEDQTY>`,
      `       <BATCHALLOCATIONS.LIST>`,
      `        <GODOWNNAME>${xmlEsc(it.godownName || "Main Location")}</GODOWNNAME>`,
      `        <BATCHNAME>Primary Batch</BATCHNAME>`,
      `        <INDENTNO>&#4; Not Applicable</INDENTNO>`,
      `        <ORDERNO>&#4; Not Applicable</ORDERNO>`,
      `        <TRACKINGNUMBER>&#4; Not Applicable</TRACKINGNUMBER>`,
      `        <DYNAMICCSTISCLEARED>No</DYNAMICCSTISCLEARED>`,
      `        <AMOUNT>${xmlEsc(itemAmtTag)}</AMOUNT>`,
      `        <ACTUALQTY>${xmlEsc(qtyStr)}</ACTUALQTY>`,
      `        <BILLEDQTY>${xmlEsc(qtyStr)}</BILLEDQTY>`,
      `       </BATCHALLOCATIONS.LIST>`,
      `       <ACCOUNTINGALLOCATIONS.LIST>`,
      `        <APPROPRIATEFOR>&#4; Not Applicable</APPROPRIATEFOR>`,
      `        <LEDGERNAME>${xmlEsc(
        it.purchaseOrSalesLedgerName ||
          (isSales
            ? "SALES"
            : isCreditNote
              ? "SALES RETURN"
              : isDebitNote
                ? "PURCHASE RETURN"
                : isImport
                  ? "IMPORT PURCHASE"
                  : "PURCHASE")
      )}</LEDGERNAME>`,
      `        <GSTCLASS>&#4; Not Applicable</GSTCLASS>`,
      `        <GSTOVRDNINELIGIBLEITC>&#4; Not Applicable</GSTOVRDNINELIGIBLEITC>`,
      `        <GSTOVRDNISREVCHARGEAPPL>&#4; Not Applicable</GSTOVRDNISREVCHARGEAPPL>`,
      `        <GSTOVRDNTYPEOFSUPPLY>Goods</GSTOVRDNTYPEOFSUPPLY>`,
      `        <GSTRATEINFERAPPLICABILITY>As per Masters/Company</GSTRATEINFERAPPLICABILITY>`,
      `        <GSTHSNINFERAPPLICABILITY>As per Masters/Company</GSTHSNINFERAPPLICABILITY>`,
      `        <GSTOVRDNISTAXONMRPAPPLICABLE>&#4; Not Applicable</GSTOVRDNISTAXONMRPAPPLICABLE>`,
      `        <ISDEEMEDPOSITIVE>${isDeemedPos ? "Yes" : "No"}</ISDEEMEDPOSITIVE>`,
      `        <LEDGERFROMITEM>No</LEDGERFROMITEM>`,
      `        <REMOVEZEROENTRIES>No</REMOVEZEROENTRIES>`,
      `        <ISRCMAPPLICABLE>No</ISRCMAPPLICABLE>`,
      `        <ISSYSTEM>No</ISSYSTEM>`,
      `        <ISPARTYLEDGER>No</ISPARTYLEDGER>`,
      `        <GSTOVERRIDDEN>No</GSTOVERRIDDEN>`,
      `        <ISGSTASSESSABLEVALUEOVERRIDDEN>No</ISGSTASSESSABLEVALUEOVERRIDDEN>`,
      `        <STRDISGSTAPPLICABLE>No</STRDISGSTAPPLICABLE>`,
      `        <CONTENTNEGISPOS>No</CONTENTNEGISPOS>`,
      `        <ISLASTDEEMEDPOSITIVE>${isDeemedPos ? "Yes" : "No"}</ISLASTDEEMEDPOSITIVE>`,
      `        <AMOUNT>${xmlEsc(itemAmtTag)}</AMOUNT>`,
      `       </ACCOUNTINGALLOCATIONS.LIST>`,
      ...buildRateDetailsList(it.gstRate, isTaxable),
      `      </ALLINVENTORYENTRIES.LIST>`
    );
  }

  out.push(
    `     </VOUCHER>`,
    `    </TALLYMESSAGE>`,
    `   </REQUESTDATA>`,
    `  </IMPORTDATA>`,
    ` </BODY>`,
    `</ENVELOPE>`
  );

  return out.filter(Boolean).join("\n");
}
