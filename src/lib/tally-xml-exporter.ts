import { resolvePanFromInputs } from "@/lib/gstin-utils";
import type {
  AccountGroup,
  BankAllocation,
  BillAllocation,
  GlAccount,
  Godown,
  InventoryItem,
  PartyProfile,
  UnitMaster,
  Voucher,
  VoucherInventoryLine,
} from "@/db/schema";

interface JournalLineLite {
  voucher_id: string;
  account_id: string;
  line_no: number;
  debit: string;
  credit: string;
  is_party_ledger?: boolean;
  currency_code?: string;
  exchange_rate?: string;
  forex_amount?: string;
  description?: string;
}

function stripXmlControlChars(value: unknown): string {
  return String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, "");
}

function cleanExportUnit(value: unknown, fallback = "PCS"): string {
  const cleaned = stripXmlControlChars(value).replace(/\bnot applicable\b/gi, "").trim();
  return cleaned || fallback;
}

function escapeXml(value: unknown): string {
  return stripXmlControlChars(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function isoToTallyDate(iso: string | null | undefined): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) {
    const ist = new Date(Date.now() + 330 * 60_000);
    const fyStart = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
    return `${fyStart}0401`;
  }
  return iso.slice(0, 10).replace(/-/g, "");
}

function mapAppVoucherToTallyName(v: Voucher): string {
  if (v.voucher_sub_type?.trim()) return v.voucher_sub_type.trim();
  switch (v.voucher_type) {
    case "SALES":
      return "Sales";
    case "PURCHASE":
      return "Purchase";
    case "RECEIPT":
      return "Receipt";
    case "PAYMENT":
      return "Payment";
    case "CONTRA":
      return "Contra";
    case "JOURNAL":
      return "Journal";
    case "CREDIT_NOTE":
      return "Credit Note";
    case "DEBIT_NOTE":
      return "Debit Note";
    case "STOCK_JOURNAL":
      return "Stock Journal";
    case "PHYSICAL_STOCK":
      return "Physical Stock";
    case "PURCHASE_ORDER":
      return "Purchase Order";
    case "SALES_ORDER":
      return "Sales Order";
    case "MANUFACTURING":
      return "Stock Journal";
    default:
      return "Journal";
  }
}

export function buildTallyExportEnvelope(params: {
  companyName: string;
  accountGroups?: AccountGroup[];
  units?: UnitMaster[];
  godowns?: Godown[];
  accounts?: GlAccount[];
  parties?: PartyProfile[];
  items?: InventoryItem[];
  vouchers: Voucher[];
  journalLines: JournalLineLite[];
  inventoryLines?: VoucherInventoryLine[];
  billAllocations?: BillAllocation[];
  bankAllocations?: BankAllocation[];
  includeMasters?: boolean;
}): string {
  const {
    companyName,
    accountGroups = [],
    units = [],
    godowns = [],
    accounts = [],
    parties = [],
    items = [],
    vouchers,
    journalLines,
    inventoryLines = [],
    billAllocations = [],
    bankAllocations = [],
    includeMasters = true,
  } = params;

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const itemById = new Map(items.map((it) => [it.id, it]));
  const itemByCleanName = new Map<string, InventoryItem>();
  for (const it of items) {
    itemByCleanName.set(it.name.trim().toLowerCase(), it);
    if (it.tally_original_name) itemByCleanName.set(it.tally_original_name.trim().toLowerCase(), it);
  }
  const partyByName = new Map<string, PartyProfile>();
  for (const p of parties) {
    partyByName.set(p.name.trim().toLowerCase(), p);
    if (p.tally_original_name) partyByName.set(p.tally_original_name.trim().toLowerCase(), p);
  }
  const resolveTallyItemName = (il: VoucherInventoryLine): string => {
    const matched = (il.item_id ? itemById.get(il.item_id) : undefined) ?? itemByCleanName.get((il.item_name || "").trim().toLowerCase());
    return matched?.tally_original_name?.trim() || matched?.name || il.item_name;
  };
  const resolveTallyLedgerName = (acc: GlAccount | undefined, fallback: string): string =>
    acc?.tally_original_name?.trim() || acc?.name || fallback;

  const jLinesByVch = new Map<string, JournalLineLite[]>();
  for (const jl of journalLines) {
    const arr = jLinesByVch.get(jl.voucher_id) ?? [];
    arr.push(jl);
    jLinesByVch.set(jl.voucher_id, arr);
  }

  const invByVch = new Map<string, VoucherInventoryLine[]>();
  for (const il of inventoryLines) {
    const arr = invByVch.get(il.voucher_id) ?? [];
    arr.push(il);
    invByVch.set(il.voucher_id, arr);
  }

  const billsByVch = new Map<string, BillAllocation[]>();
  for (const b of billAllocations) {
    const arr = billsByVch.get(b.voucher_id) ?? [];
    arr.push(b);
    billsByVch.set(b.voucher_id, arr);
  }

  const banksByVch = new Map<string, BankAllocation[]>();
  for (const bk of bankAllocations) {
    const arr = banksByVch.get(bk.voucher_id) ?? [];
    arr.push(bk);
    banksByVch.set(bk.voucher_id, arr);
  }

  const chunks: string[] = [];
  chunks.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  chunks.push(`<ENVELOPE>`);
  chunks.push(` <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>`);
  chunks.push(` <BODY>`);
  chunks.push(`  <IMPORTDATA>`);
  chunks.push(`   <REQUESTDESC>`);
  chunks.push(`    <REPORTNAME>${includeMasters ? "All Masters" : "Vouchers"}</REPORTNAME>`);
  chunks.push(
    `    <STATICVARIABLES><SVCURRENTCOMPANY>${escapeXml(companyName)}</SVCURRENTCOMPANY></STATICVARIABLES>`
  );
  chunks.push(`   </REQUESTDESC>`);
  chunks.push(`   <REQUESTDATA>`);

  if (includeMasters) {
    for (const g of accountGroups) {
      chunks.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">`);
      chunks.push(`     <GROUP NAME="${escapeXml(g.name)}" ACTION="Create">`);
      chunks.push(`      <NAME>${escapeXml(g.name)}</NAME>`);
      if (g.parent_group_name) chunks.push(`      <PARENT>${escapeXml(g.parent_group_name)}</PARENT>`);
      chunks.push(`      <ISREVENUE>${g.is_revenue ? "Yes" : "No"}</ISREVENUE>`);
      chunks.push(`      <ISDEEMEDPOSITIVE>${g.is_deemed_positive ? "Yes" : "No"}</ISDEEMEDPOSITIVE>`);
      chunks.push(`      <AFFECTSGROSSPROFIT>${g.affects_gross_profit ? "Yes" : "No"}</AFFECTSGROSSPROFIT>`);
      chunks.push(`     </GROUP>`);
      chunks.push(`    </TALLYMESSAGE>`);
    }

    for (const u of units) {
      chunks.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">`);
      chunks.push(`     <UNIT NAME="${escapeXml(u.symbol)}" ACTION="Create">`);
      chunks.push(`      <NAME>${escapeXml(u.symbol)}</NAME>`);
      chunks.push(`      <ORIGINALNAME>${escapeXml(u.formal_name || u.symbol)}</ORIGINALNAME>`);
      if (u.uqc_code) chunks.push(`      <GSTREPUOM>${escapeXml(u.uqc_code)}</GSTREPUOM>`);
      chunks.push(`      <DECIMALPLACES>${u.decimal_places ?? 2}</DECIMALPLACES>`);
      chunks.push(`      <ISSIMPLEUNIT>${u.is_simple_unit ? "Yes" : "No"}</ISSIMPLEUNIT>`);
      chunks.push(`     </UNIT>`);
      chunks.push(`    </TALLYMESSAGE>`);
    }

    for (const gd of godowns) {
      chunks.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">`);
      chunks.push(`     <GODOWN NAME="${escapeXml(gd.name)}" ACTION="Create">`);
      chunks.push(`      <NAME>${escapeXml(gd.name)}</NAME>`);
      if (gd.parent_godown_name) chunks.push(`      <PARENT>${escapeXml(gd.parent_godown_name)}</PARENT>`);
      chunks.push(`     </GODOWN>`);
      chunks.push(`    </TALLYMESSAGE>`);
    }

    for (const acc of accounts) {
      const party =
        partyByName.get(acc.name.trim().toLowerCase()) ??
        (acc.tally_original_name ? partyByName.get(acc.tally_original_name.trim().toLowerCase()) : undefined);
      const xmlLedgerName = resolveTallyLedgerName(acc, acc.name);
      const openBal = Number(acc.opening_balance || 0);
      const signedOpen = acc.opening_balance_type === "DR" ? -Math.abs(openBal) : Math.abs(openBal);
      const parentName =
        acc.parent_group_name ||
        acc.sub_group ||
        (acc.account_group === "ASSET"
          ? "Current Assets"
          : acc.account_group === "LIABILITY"
            ? "Current Liabilities"
            : acc.account_group === "EQUITY"
              ? "Capital Account"
              : acc.account_group === "REVENUE"
                ? "Sales Accounts"
                : "Indirect Expenses");
      chunks.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">`);
      chunks.push(`     <LEDGER NAME="${escapeXml(xmlLedgerName)}" ACTION="Create">`);
      chunks.push(`      <NAME>${escapeXml(xmlLedgerName)}</NAME>`);
      chunks.push(`      <PARENT>${escapeXml(parentName)}</PARENT>`);
      chunks.push(`      <OPENINGBALANCE>${signedOpen.toFixed(2)}</OPENINGBALANCE>`);
      chunks.push(`      <ISBILLWISEON>${acc.is_billwise_on ? "Yes" : "No"}</ISBILLWISEON>`);
      if (party?.gstin) chunks.push(`      <PARTYGSTIN>${escapeXml(party.gstin)}</PARTYGSTIN>`);
      if (party?.gst_registration_type) {
        chunks.push(`      <GSTREGISTRATIONTYPE>${escapeXml(party.gst_registration_type)}</GSTREGISTRATIONTYPE>`);
      }
      if (party?.state) chunks.push(`      <LEDSTATENAME>${escapeXml(party.state)}</LEDSTATENAME>`);
      if (party?.country_of_residence) {
        chunks.push(`      <COUNTRYOFRESIDENCE>${escapeXml(party.country_of_residence)}</COUNTRYOFRESIDENCE>`);
      }
      const resolvedPan = resolvePanFromInputs(party?.pan, party?.gstin);
      if (resolvedPan) chunks.push(`      <INCOMETAXNUMBER>${escapeXml(resolvedPan)}</INCOMETAXNUMBER>`);
      chunks.push(`     </LEDGER>`);
      chunks.push(`    </TALLYMESSAGE>`);
    }

    for (const it of items) {
      const xmlItemName = it.tally_original_name?.trim() || it.name;
      chunks.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">`);
      chunks.push(`     <STOCKITEM NAME="${escapeXml(xmlItemName)}" ACTION="Create">`);
      chunks.push(`      <NAME>${escapeXml(xmlItemName)}</NAME>`);
      if (it.stock_group_name) chunks.push(`      <PARENT>${escapeXml(it.stock_group_name)}</PARENT>`);
      if (it.stock_category_name) chunks.push(`      <CATEGORY>${escapeXml(it.stock_category_name)}</CATEGORY>`);
      chunks.push(`      <BASEUNITS>${escapeXml(cleanExportUnit(it.unit, "PCS"))}</BASEUNITS>`);
      if (it.hsn_code) {
        chunks.push(
          `      <HSNDETAILS.LIST><APPLICABLEFROM>20200401</APPLICABLEFROM><HSNCODE>${escapeXml(it.hsn_code)}</HSNCODE></HSNDETAILS.LIST>`
        );
      }
      chunks.push(
        `      <GSTDETAILS.LIST><APPLICABLEFROM>20200401</APPLICABLEFROM><STATEWISEDETAILS.LIST><STATENAME>&#4; Any</STATENAME><RATEDETAILS.LIST><GSTRATEDUTYHEAD>IGST</GSTRATEDUTYHEAD><GSTRATE>${Number(it.gst_rate || 0).toFixed(2)}</GSTRATE></RATEDETAILS.LIST></STATEWISEDETAILS.LIST></GSTDETAILS.LIST>`
      );
      chunks.push(`     </STOCKITEM>`);
      chunks.push(`    </TALLYMESSAGE>`);
    }
  }

  for (const v of vouchers) {
    const vchTypeName = mapAppVoucherToTallyName(v);
    const vDate = isoToTallyDate(v.posting_date);
    const effDate = isoToTallyDate(v.effective_date || v.posting_date);
    const isCancelled = v.status === "CANCELLED" || v.status === "REVERSED";
    const isOptional =
      v.status === "OPTIONAL" ||
      v.status === "DRAFT" ||
      v.voucher_type === "PURCHASE_ORDER" ||
      v.voucher_type === "PURCHASE_REQUISITION" ||
      v.voucher_type === "SALES_ORDER";
    const vLines = jLinesByVch.get(v.id) ?? [];
    const vInv = invByVch.get(v.id) ?? [];
    const vBills = billsByVch.get(v.id) ?? [];
    const vBanks = banksByVch.get(v.id) ?? [];

    chunks.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">`);
    chunks.push(
      `     <VOUCHER VCHTYPE="${escapeXml(vchTypeName)}" ACTION="Create" OBJVIEW="Accounting Voucher View">`
    );
    chunks.push(`      <DATE>${vDate}</DATE>`);
    chunks.push(`      <EFFECTIVEDATE>${effDate}</EFFECTIVEDATE>`);
    if (v.tally_guid) chunks.push(`      <GUID>${escapeXml(v.tally_guid)}</GUID>`);
    chunks.push(`      <VOUCHERTYPENAME>${escapeXml(vchTypeName)}</VOUCHERTYPENAME>`);
    chunks.push(`      <VOUCHERNUMBER>${escapeXml(v.voucher_number)}</VOUCHERNUMBER>`);
    if (v.supplier_invoice_no) chunks.push(`      <REFERENCE>${escapeXml(v.supplier_invoice_no)}</REFERENCE>`);
    if (v.supplier_invoice_date) {
      chunks.push(`      <REFERENCEDATE>${isoToTallyDate(v.supplier_invoice_date)}</REFERENCEDATE>`);
    }
    if (v.party_name) {
      const matchedParty = partyByName.get(v.party_name.trim().toLowerCase());
      const xmlPartyName = matchedParty?.tally_original_name?.trim() || v.party_name;
      chunks.push(`      <PARTYLEDGERNAME>${escapeXml(xmlPartyName)}</PARTYLEDGERNAME>`);
    }
    if (v.party_gstin) chunks.push(`      <PARTYGSTIN>${escapeXml(v.party_gstin)}</PARTYGSTIN>`);
    if (v.place_of_supply) chunks.push(`      <PLACEOFSUPPLY>${escapeXml(v.place_of_supply)}</PLACEOFSUPPLY>`);
    if (v.country_of_residence) chunks.push(`      <COUNTRYOFRESIDENCE>${escapeXml(v.country_of_residence)}</COUNTRYOFRESIDENCE>`);
    if (v.bill_of_entry_no) chunks.push(`      <BILLOFENTRYNO>${escapeXml(v.bill_of_entry_no)}</BILLOFENTRYNO>`);
    if (v.bill_of_entry_date) chunks.push(`      <BILLOFENTRYDATE>${isoToTallyDate(v.bill_of_entry_date)}</BILLOFENTRYDATE>`);
    if (v.port_code) chunks.push(`      <PORTCODE>${escapeXml(v.port_code)}</PORTCODE>`);
    if (Number(v.assessable_value || 0) > 0) {
      chunks.push(`      <GSTOVRDNASSESSABLEVALUE>${Number(v.assessable_value).toFixed(2)}</GSTOVRDNASSESSABLEVALUE>`);
    }
    if (v.irn_no) chunks.push(`      <IRN>${escapeXml(v.irn_no)}</IRN>`);
    if (v.eway_bill_no) chunks.push(`      <EWAYBILLNO>${escapeXml(v.eway_bill_no)}</EWAYBILLNO>`);
    if (v.narration) chunks.push(`      <NARRATION>${escapeXml(v.narration)}</NARRATION>`);
    chunks.push(`      <ISCANCELLED>${isCancelled ? "Yes" : "No"}</ISCANCELLED>`);
    chunks.push(`      <ISOPTIONAL>${isOptional ? "Yes" : "No"}</ISOPTIONAL>`);

    const usedBillIdx = new Set<number>();
    const usedBankIdx = new Set<number>();
    for (const jl of vLines) {
      const acc = accountById.get(jl.account_id);
      const ledgerName = resolveTallyLedgerName(acc, jl.description || "Suspense A/c");
      const dr = Number(jl.debit || 0);
      const cr = Number(jl.credit || 0);
      // Tally convention: Debit is negative (<0), Credit is positive (>0)
      const tallySigned = Number((cr - dr).toFixed(2));
      const deemedPositive = dr >= cr;
      const lineSide = deemedPositive ? "DR" : "CR";
      const fxSuffix =
        jl.currency_code && jl.currency_code !== "INR" && Number(jl.forex_amount || 0) !== 0
          ? `${tallySigned < 0 ? "-" : ""}${Math.abs(Number(jl.forex_amount)).toFixed(4)} ${jl.currency_code} @ ₹${Number(jl.exchange_rate || 1).toFixed(4)} = ${tallySigned.toFixed(2)}`
          : tallySigned.toFixed(2);

      chunks.push(`      <ALLLEDGERENTRIES.LIST>`);
      chunks.push(`       <LEDGERNAME>${escapeXml(ledgerName)}</LEDGERNAME>`);
      chunks.push(`       <ISDEEMEDPOSITIVE>${deemedPositive ? "Yes" : "No"}</ISDEEMEDPOSITIVE>`);
      chunks.push(`       <ISPARTYLEDGER>${jl.is_party_ledger ? "Yes" : "No"}</ISPARTYLEDGER>`);
      chunks.push(`       <AMOUNT>${escapeXml(fxSuffix)}</AMOUNT>`);

      const matchingBills: BillAllocation[] = [];
      for (let bi = 0; bi < vBills.length; bi++) {
        if (usedBillIdx.has(bi)) continue;
        const b = vBills[bi];
        if (b.account_id !== jl.account_id) continue;
        const hasOtherSideMatch = vLines.some(
          (other) =>
            other !== jl &&
            other.account_id === jl.account_id &&
            (Number(other.debit || 0) >= Number(other.credit || 0) ? "DR" : "CR") === b.dr_cr
        );
        if (b.dr_cr !== lineSide && hasOtherSideMatch) continue;
        usedBillIdx.add(bi);
        matchingBills.push(b);
      }
      for (const b of matchingBills) {
        chunks.push(`       <BILLALLOCATIONS.LIST>`);
        chunks.push(`        <NAME>${escapeXml(b.bill_name)}</NAME>`);
        chunks.push(`        <BILLTYPE>${escapeXml(b.bill_type)}</BILLTYPE>`);
        chunks.push(`        <AMOUNT>${(b.dr_cr === "DR" ? -Math.abs(Number(b.amount)) : Math.abs(Number(b.amount))).toFixed(2)}</AMOUNT>`);
        chunks.push(`       </BILLALLOCATIONS.LIST>`);
      }

      const matchingBanks: BankAllocation[] = [];
      for (let bki = 0; bki < vBanks.length; bki++) {
        if (usedBankIdx.has(bki)) continue;
        const bk = vBanks[bki];
        if (bk.bank_account_id !== jl.account_id) continue;
        usedBankIdx.add(bki);
        matchingBanks.push(bk);
      }
      for (const bk of matchingBanks) {
        chunks.push(`       <BANKALLOCATIONS.LIST>`);
        chunks.push(`        <TRANSACTIONTYPE>${escapeXml(bk.transaction_type)}</TRANSACTIONTYPE>`);
        if (bk.payment_favouring) chunks.push(`        <PAYMENTFAVOURING>${escapeXml(bk.payment_favouring)}</PAYMENTFAVOURING>`);
        if (bk.instrument_no) chunks.push(`        <INSTRUMENTNUMBER>${escapeXml(bk.instrument_no)}</INSTRUMENTNUMBER>`);
        if (bk.instrument_date) chunks.push(`        <INSTRUMENTDATE>${isoToTallyDate(bk.instrument_date)}</INSTRUMENTDATE>`);
        if (bk.bankers_date) chunks.push(`        <BANKERSDATE>${isoToTallyDate(bk.bankers_date)}</BANKERSDATE>`);
        chunks.push(`        <AMOUNT>${Math.abs(Number(bk.amount)).toFixed(2)}</AMOUNT>`);
        chunks.push(`       </BANKALLOCATIONS.LIST>`);
      }
      chunks.push(`      </ALLLEDGERENTRIES.LIST>`);
    }

    for (const il of vInv) {
      if (il.entry_direction === "NONE") continue;
      const qty = Number(il.qty || 0);
      const billed = Number(il.billed_qty || il.qty || 0);
      const unit = cleanExportUnit(il.unit_code, "PCS");
      const rateUnit = cleanExportUnit(il.rate_unit_code, unit);
      const altUnitClean = cleanExportUnit(il.alt_unit_code, "");
      const altTxt =
        Number(il.alt_qty || 0) > 0 && altUnitClean ? ` = ${Number(il.alt_qty).toFixed(4)} ${altUnitClean}` : "";
      const isIn = il.entry_direction === "IN";
      const isPhys = il.entry_direction === "PHYS";
      const txnVal = Math.abs(Number(il.taxable_amount || 0));
      const assessable = Math.abs(Number(il.assessable_value || 0));
      const hasDistinctAssessable = assessable > 0 && Math.abs(assessable - txnVal) > 0.01;
      const isForex = il.currency_code && il.currency_code !== "INR" && Number(il.forex_amount || 0) > 0;
      const fxSymbol =
        il.currency_code === "USD"
          ? "$"
          : il.currency_code === "EUR"
            ? "€"
            : il.currency_code === "GBP"
              ? "£"
              : il.currency_code === "CNY"
                ? "¥"
                : il.currency_code;
      const rawRateNum = Number(il.rate || 0);
      const exRateNum = Number(il.exchange_rate || 1) || 1;
      const fxRatePerUnit = isForex && billed > 0 ? Math.abs(Number(il.forex_amount)) / billed : 0;
      // Guard against legacy Studio bills that saved unit rate in forex (USD) instead of INR
      const rateNum =
        isForex && fxRatePerUnit > 0 && exRateNum > 2 && Math.abs(rawRateNum - fxRatePerUnit) <= Math.max(0.01, fxRatePerUnit * 0.02)
          ? Number((rawRateNum * exRateNum).toFixed(4))
          : rawRateNum;
      const rateTag = isForex
        ? `${fxRatePerUnit.toFixed(4)} ${fxSymbol} = ₹ ${rateNum.toFixed(2)}/${rateUnit}`
        : `${rateNum.toFixed(4)}/${rateUnit}`;
      const signedInr = isIn ? -txnVal : txnVal;
      const amtTag = isForex
        ? `${isIn ? "-" : ""}${Math.abs(Number(il.forex_amount)).toFixed(4)} ${fxSymbol} @ ₹ ${Number(il.exchange_rate || 1).toFixed(4)}/ ${fxSymbol} = ${signedInr < 0 ? "-" : ""}₹ ${Math.abs(signedInr).toFixed(2)}`
        : signedInr.toFixed(2);
      chunks.push(`      <ALLINVENTORYENTRIES.LIST>`);
      chunks.push(`       <STOCKITEMNAME>${escapeXml(resolveTallyItemName(il))}</STOCKITEMNAME>`);
      if (il.hsn_code) {
        chunks.push(`       <GSTHSNNAME>${escapeXml(il.hsn_code)}</GSTHSNNAME>`);
        chunks.push(`       <GSTOVRDNTAXABILITY>${Number(il.gst_rate || 0) > 0 ? "Taxable" : "Exempt"}</GSTOVRDNTAXABILITY>`);
      }
      chunks.push(`       <ISDEEMEDPOSITIVE>${isIn || isPhys ? "Yes" : "No"}</ISDEEMEDPOSITIVE>`);
      if (hasDistinctAssessable) {
        chunks.push(`       <ISGSTASSESSABLEVALUEOVERRIDDEN>Yes</ISGSTASSESSABLEVALUEOVERRIDDEN>`);
      }
      chunks.push(`       <RATE>${escapeXml(rateTag)}</RATE>`);
      chunks.push(`       <AMOUNT>${escapeXml(amtTag)}</AMOUNT>`);
      if (hasDistinctAssessable) {
        chunks.push(`       <GSTOVRDNASSESSABLEVALUE>${(isIn ? -assessable : assessable).toFixed(2)}</GSTOVRDNASSESSABLEVALUE>`);
      }
      chunks.push(`       <ACTUALQTY>${qty.toFixed(4)} ${escapeXml(unit)}${escapeXml(altTxt)}</ACTUALQTY>`);
      chunks.push(`       <BILLEDQTY>${billed.toFixed(4)} ${escapeXml(unit)}${escapeXml(altTxt)}</BILLEDQTY>`);
      chunks.push(`       <BATCHALLOCATIONS.LIST>`);
      chunks.push(`        <GODOWNNAME>${escapeXml(il.godown_name || "Main Location")}</GODOWNNAME>`);
      chunks.push(`        <BATCHNAME>${escapeXml(il.batch_name || "Primary Batch")}</BATCHNAME>`);
      if (isPhys && Number(il.phys_diff_qty || 0) !== 0) {
        chunks.push(`        <BATCHPHYSDIFF>${Number(il.phys_diff_qty).toFixed(4)} ${escapeXml(unit)}</BATCHPHYSDIFF>`);
      }
      chunks.push(`        <AMOUNT>${escapeXml(amtTag)}</AMOUNT>`);
      chunks.push(`        <ACTUALQTY>${qty.toFixed(4)} ${escapeXml(unit)}${escapeXml(altTxt)}</ACTUALQTY>`);
      chunks.push(`        <BILLEDQTY>${billed.toFixed(4)} ${escapeXml(unit)}${escapeXml(altTxt)}</BILLEDQTY>`);
      chunks.push(`       </BATCHALLOCATIONS.LIST>`);
      chunks.push(`      </ALLINVENTORYENTRIES.LIST>`);
    }

    chunks.push(`     </VOUCHER>`);
    chunks.push(`    </TALLYMESSAGE>`);
  }

  chunks.push(`   </REQUESTDATA>`);
  chunks.push(`  </IMPORTDATA>`);
  chunks.push(` </BODY>`);
  chunks.push(`</ENVELOPE>`);

  return chunks.join("\n");
}
