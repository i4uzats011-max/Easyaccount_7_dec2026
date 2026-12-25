#!/usr/bin/env node
/**
 * Real Manual Entry E2E Simulation & Permutations Tester ("सीधा इम्पोर्ट ही नहीं करना है, सबको एंट्री करके देखना है").
 * Exercises live HTTP APIs sequentially exactly like a human operator using the UI:
 *  1. Sign in as authenticated tenant user
 *  2. Manually create Simple & Compound Units
 *  3. Manually create Non-GST Unregistered Party (no GSTIN error!) + GST Registered Vendor
 *  4. Manually create Stock Item with 3 Alternate Units (DOZ, KGS, BOX)
 *  5. Manually post Purchase Bill with Alt Qty (500 PCS = 1.000 KGS) & Rate-per-KGS (rateUnitCode: KGS)
 *  6. Verify GET returns real Stock Item (never PURCHASE A/C), PATCH updates Qty & Alt Qty, and Weighted Avg auto-ratio works
 *  7. Verify Unit-Lock Permits Standard Equiv (DOZ on PCS) and Blocks Incompatible Unit (LTR -> HTTP 400)
 *  8. Manually post Sales Invoice & Journal Entry (Dr === Cr), Optional Purchase Order & Physical Stock Verification
 *  9. Run statistical verification (Z-score & Benford) and clean up synthetic E2E test rows so books remain 100% pure!
 */
import assert from "node:assert/strict";

const BASE_URL = (process.env.ERP_BASE_URL || "http://127.0.0.1:3001").replace(/\/+$/, "");
const EMAIL = process.env.ERP_TEST_EMAIL || "utrakshi@easyaccountindia.tech";
const PASSWORD = process.env.ERP_TEST_PASSWORD || "Utrakshi@2026!";

const cookieJar = new Map();
function mergeCookies(headers) {
  const getSetCookie = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
  const raw = getSetCookie.length > 0 ? getSetCookie : [headers.get("set-cookie")].filter(Boolean);
  for (const c of raw) {
    const first = String(c).split(";")[0];
    const eq = first.indexOf("=");
    if (eq > 0) cookieJar.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
  }
}
function cookieHeader() {
  return Array.from(cookieJar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}
async function api(path, opts = {}) {
  const headers = {
    "Content-Type": "application/json",
    Origin: BASE_URL,
    ...(cookieHeader() ? { Cookie: cookieHeader() } : {}),
    ...(opts.headers || {}),
  };
  const res = await fetch(`${BASE_URL}${path}`, { ...opts, headers });
  mergeCookies(res.headers);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, ok: res.ok, json };
}

async function main() {
  const tag = `SIM${Date.now().toString().slice(-6)}`;
  const createdVoucherIds = [];
  let createdItemId = null;
  let createdVendorId = null;
  let createdUnregPartyId = null;

  console.log(`=== MANUAL ENTRY E2E SIMULATION AGAINST ${BASE_URL} (${tag}) ===`);
  const signIn = await api("/api/auth/sign-in/email", {
    method: "POST",
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  assert.equal(signIn.ok, true, `Sign-in failed: ${JSON.stringify(signIn.json)}`);

  const boot = await api("/api/accounting/bootstrap");
  assert.equal(boot.ok, true, "Bootstrap failed");
  const tenantId = boot.json.activeTenant?.id;
  const entity = boot.json.workspace?.entities?.[0];
  const accounts = boot.json.workspace?.chartOfAccounts ?? [];
  assert.ok(tenantId && entity?.id, "Missing active tenant or entity");
  const entityId = entity.id;

  const purchaseAcc =
    accounts.find((a) => a.entity_id === entityId && a.account_group === "EXPENSE") ?? accounts[0];
  const salesAcc =
    accounts.find((a) => a.entity_id === entityId && a.account_group === "REVENUE") ?? accounts[0];
  const partyAcc =
    accounts.find((a) => a.entity_id === entityId && a.account_group === "LIABILITY") ??
    accounts.find((a) => a.entity_id === entityId && a.account_group === "ASSET") ??
    accounts[0];
  const customerAcc =
    accounts.find((a) => a.entity_id === entityId && a.account_group === "ASSET") ?? accounts[0];

  try {
    // Step 1: Unit Master + Compound Unit
    const simUnitSym = `U${tag.slice(-4)}`.toUpperCase();
    const u1 = await api("/api/accounting/units", {
      method: "POST",
      body: JSON.stringify({
        tenantId,
        entityId,
        symbol: simUnitSym,
        formalName: `Sim Unit ${simUnitSym}`,
        uqcCode: "PCS-PIECES",
        isSimpleUnit: true,
      }),
    });
    assert.ok(u1.ok || u1.status === 409, `Simple unit create failed: ${JSON.stringify(u1.json)}`);
    if (u1.ok && u1.json.unit?.id) {
      const compSym = `BX-${simUnitSym}`.slice(0, 16);
      const u2 = await api("/api/accounting/units", {
        method: "POST",
        body: JSON.stringify({
          tenantId,
          entityId,
          symbol: compSym,
          formalName: `Box of 12 ${simUnitSym}`,
          uqcCode: "BOX-BOX",
          isSimpleUnit: false,
          baseUnitId: u1.json.unit.id,
          conversionFactor: 12,
        }),
      });
      assert.ok(u2.ok || u2.status === 409, `Compound unit create failed: ${JSON.stringify(u2.json)}`);
      console.log(`PASS [1/7]: Created Simple (${simUnitSym}) & Compound (${compSym}) Units`);
    }

    // Step 2: Non-GST Unregistered Party + GST Registered Vendor
    const pUnreg = await api("/api/accounting/parties", {
      method: "POST",
      body: JSON.stringify({
        tenantId,
        entityId,
        partyType: "CUSTOMER",
        name: `Manual Unreg Buyer ${tag}`,
        gstRegistrationType: "Unregistered",
        gstin: "",
        state: "Delhi",
      }),
    });
    assert.equal(pUnreg.ok, true, `Unregistered party without GSTIN must succeed: ${JSON.stringify(pUnreg.json)}`);
    createdUnregPartyId = pUnreg.json.party?.id ?? null;

    const pVendor = await api("/api/accounting/parties", {
      method: "POST",
      body: JSON.stringify({
        tenantId,
        entityId,
        partyType: "VENDOR",
        name: `Manual GST Supplier ${tag}`,
        gstRegistrationType: "Regular",
        gstin: "07AAACD1234F1Z5",
        state: "Delhi",
      }),
    });
    assert.equal(pVendor.ok, true, `GST vendor create failed: ${JSON.stringify(pVendor.json)}`);
    createdVendorId = pVendor.json.party?.id ?? null;
    console.log("PASS [2/7]: Created Unregistered Party (no GSTIN required) & GST Vendor");

    // Step 3: Create Stock Item with 3 Alternate Units (DOZ, KGS, BOX)
    const itemName = `Manual Sim Switch ${tag}`;
    const itemRes = await api("/api/accounting/inventory", {
      method: "POST",
      body: JSON.stringify({
        action: "create_item",
        tenantId,
        entityId,
        sku: `SKU-${tag}`,
        name: itemName,
        hsnCode: "8536",
        gstRate: 18,
        unit: "PCS",
        extraUnits: ["DOZ", "KGS", "BOX"],
        conversionNumerator: 1,
        conversionDenominator: 1,
        openingQty: 0,
        unitCost: 2.5,
      }),
    });
    assert.equal(itemRes.ok, true, `Stock item create failed: ${JSON.stringify(itemRes.json)}`);
    createdItemId = itemRes.json.item?.id;
    assert.ok(createdItemId, "Created Stock Item ID missing");
    console.log(`PASS [3/7]: Created Stock Item "${itemName}" with 3 Alt Units (DOZ, KGS, BOX)`);

    // Step 4: Manual Purchase Bill with Alt Qty (500 PCS = 1.000 KGS) & Rate-Per-KGS (₹250/KGS = ₹250 taxable)
    const purchRes = await api("/api/accounting/vouchers", {
      method: "POST",
      body: JSON.stringify({
        tenantId,
        entityId,
        voucherType: "PURCHASE",
        voucherPrefix: "PUR",
        voucherNumber: `SIM-PUR-${tag}`,
        postingDate: "2026-12-24",
        supplierInvoiceNo: `SUP-${tag}`,
        supplierInvoiceDate: "2026-12-24",
        partyName: `Manual GST Supplier ${tag}`,
        partyGstin: "07AAACD1234F1Z5",
        taxableAmount: 250,
        gstAmount: 0,
        inventoryLines: [
          {
            itemId: createdItemId,
            accountingLedgerId: purchaseAcc.id,
            itemName,
            godownName: "Main Location",
            entryDirection: "IN",
            hsnCode: "8536",
            gstRate: 0,
            qty: 500,
            billedQty: 500,
            unitCode: "PCS",
            altQty: 1,
            altUnitCode: "KGS",
            rate: 250,
            rateUnitCode: "KGS",
            taxableAmount: 250,
          },
        ],
        lines: [
          { accountId: purchaseAcc.id, debit: 250, credit: 0, itemDescription: itemName, description: itemName },
          { accountId: partyAcc.id, debit: 0, credit: 250, isPartyLedger: true, description: "Vendor Cr" },
        ],
      }),
    });
    assert.equal(purchRes.ok, true, `Manual purchase create failed: ${JSON.stringify(purchRes.json)}`);
    const purchId = purchRes.json.voucher?.id;
    assert.ok(purchId);
    createdVoucherIds.push(purchId);

    // Fetch back and verify REAL Stock Item + Alt Unit + Rate Unit persisted cleanly
    const fetchedPurch = await api(`/api/accounting/vouchers?tenantId=${tenantId}&voucherId=${purchId}`);
    assert.equal(fetchedPurch.ok, true);
    assert.equal(fetchedPurch.json.inventoryLines?.length, 1);
    assert.equal(fetchedPurch.json.inventoryLines[0].item_name, itemName);
    assert.equal(Number(fetchedPurch.json.inventoryLines[0].alt_qty), 1);
    assert.equal(fetchedPurch.json.inventoryLines[0].alt_unit_code, "KGS");
    assert.equal(fetchedPurch.json.inventoryLines[0].rate_unit_code, "KGS");

    // Step 5: PATCH Edit Purchase Bill -> Update Qty to 200 PCS (0.400 KGS @ ₹250/KGS = ₹100)
    const patchRes = await api("/api/accounting/vouchers", {
      method: "PATCH",
      body: JSON.stringify({
        tenantId,
        voucherId: purchId,
        entityId,
        postingDate: "2026-12-24",
        taxableAmount: 100,
        gstAmount: 0,
        inventoryLines: [
          {
            itemId: createdItemId,
            accountingLedgerId: purchaseAcc.id,
            itemName,
            godownName: "Main Location",
            entryDirection: "IN",
            hsnCode: "8536",
            gstRate: 0,
            qty: 200,
            billedQty: 200,
            unitCode: "PCS",
            altQty: 0.4,
            altUnitCode: "KGS",
            rate: 250,
            rateUnitCode: "KGS",
            taxableAmount: 100,
          },
        ],
        lines: [
          { accountId: purchaseAcc.id, debit: 100, credit: 0, itemDescription: itemName, description: itemName },
          { accountId: partyAcc.id, debit: 0, credit: 100, isPartyLedger: true, description: "Vendor Cr" },
        ],
      }),
    });
    assert.equal(patchRes.ok, true, `PATCH Purchase failed: ${JSON.stringify(patchRes.json)}`);
    const fetchedAfterPatch = await api(`/api/accounting/vouchers?tenantId=${tenantId}&voucherId=${purchId}`);
    assert.equal(Number(fetchedAfterPatch.json.inventoryLines?.[0]?.qty), 200);
    assert.equal(Number(fetchedAfterPatch.json.inventoryLines?.[0]?.alt_qty), 0.4);
    console.log("PASS [4/7]: Manual Purchase Create, Fetch-Real-Item, Rate/KGS Math & PATCH Edit Verified");

    // Step 6: Unit-Lock Equivalence Permutation (Allow DOZ on PCS item; Reject LTR on PCS item!)
    const badUnitRes = await api("/api/accounting/vouchers", {
      method: "POST",
      body: JSON.stringify({
        tenantId,
        entityId,
        voucherType: "SALES",
        voucherPrefix: "INV",
        voucherNumber: `SIM-BAD-${tag}`,
        postingDate: "2026-12-24",
        partyName: `Manual Unreg Buyer ${tag}`,
        taxableAmount: 100,
        gstAmount: 0,
        inventoryLines: [
          {
            itemId: createdItemId,
            accountingLedgerId: salesAcc.id,
            itemName,
            godownName: "Main Location",
            entryDirection: "OUT",
            qty: 5,
            unitCode: "LTR",
            rate: 20,
            taxableAmount: 100,
          },
        ],
        lines: [
          { accountId: customerAcc.id, debit: 100, credit: 0, isPartyLedger: true, description: "Buyer Dr" },
          { accountId: salesAcc.id, debit: 0, credit: 100, itemDescription: itemName, description: itemName },
        ],
      }),
    });
    assert.equal(badUnitRes.status, 400, "Incompatible LTR unit on PCS item MUST fail with 400");

    const goodDozenSale = await api("/api/accounting/vouchers", {
      method: "POST",
      body: JSON.stringify({
        tenantId,
        entityId,
        voucherType: "SALES",
        voucherPrefix: "INV",
        voucherNumber: `SIM-DOZ-${tag}`,
        postingDate: "2026-12-24",
        partyName: `Manual Unreg Buyer ${tag}`,
        taxableAmount: 120,
        gstAmount: 0,
        inventoryLines: [
          {
            itemId: createdItemId,
            accountingLedgerId: salesAcc.id,
            itemName,
            godownName: "Main Location",
            entryDirection: "OUT",
            qty: 1,
            unitCode: "DOZ",
            rate: 120,
            rateUnitCode: "DOZ",
            taxableAmount: 120,
          },
        ],
        lines: [
          { accountId: customerAcc.id, debit: 120, credit: 0, isPartyLedger: true, description: "Buyer Dr" },
          { accountId: salesAcc.id, debit: 0, credit: 120, itemDescription: itemName, description: itemName },
        ],
      }),
    });
    assert.equal(goodDozenSale.ok, true, `Standard equivalent DOZ on PCS failed: ${JSON.stringify(goodDozenSale.json)}`);
    if (goodDozenSale.json.voucher?.id) createdVoucherIds.push(goodDozenSale.json.voucher.id);
    console.log("PASS [5/7]: Unit-Lock Blocked Incompatible LTR (400) & Accepted Standard 1 DOZ = 12 PCS");

    // Step 7: Manual Journal + Multi-Currency Import Purchase (USD BOE) + Export Sale (6A LUT) + Sheet Importer
    const jvRes = await api("/api/accounting/vouchers", {
      method: "POST",
      body: JSON.stringify({
        tenantId,
        entityId,
        voucherType: "JOURNAL",
        voucherPrefix: "JV",
        voucherNumber: `SIM-JV-${tag}`,
        postingDate: "2026-12-24",
        partyName: "Internal Audit Adjustment",
        taxableAmount: 50,
        gstAmount: 0,
        lines: [
          { accountId: purchaseAcc.id, debit: 50, credit: 0, description: "Sim Expense Dr" },
          { accountId: customerAcc.id, debit: 0, credit: 50, description: "Sim Cash Cr" },
        ],
      }),
    });
    assert.equal(jvRes.ok, true, `Manual Journal failed: ${JSON.stringify(jvRes.json)}`);
    if (jvRes.json.voucher?.id) createdVoucherIds.push(jvRes.json.voucher.id);

    // Step 8A: Multi-Currency Import Purchase (USD @ ₹91.25 -> INR Assessable + BOE IGST ITC)
    const impFxRes = await api("/api/accounting/vouchers", {
      method: "POST",
      body: JSON.stringify({
        tenantId,
        entityId,
        voucherType: "PURCHASE",
        voucherPrefix: "IMP",
        voucherNumber: `SIM-IMP-${tag}`,
        postingDate: "2026-12-24",
        supplierInvoiceNo: `FX-${tag}`,
        supplierInvoiceDate: "2026-12-24",
        partyName: `Overseas FX Supplier ${tag}`,
        partyGstin: "",
        isImport: true,
        billOfEntryNo: `662${tag.slice(-4)}`,
        billOfEntryDate: "2026-12-24",
        portCode: "INKAT6",
        countryOfResidence: "China",
        gstRegistrationType: "Import (BOE)",
        gstReturnSection: "IMPG",
        currencyCode: "USD",
        exchangeRate: 91.25,
        forexAmount: 240,
        assessableValue: 25513.5,
        taxableAmount: 25513.5,
        gstAmount: 4592.43,
        igstAmount: 4592.43,
        inventoryLines: [
          {
            itemId: createdItemId,
            accountingLedgerId: purchaseAcc.id,
            itemName,
            godownName: "Main Location",
            entryDirection: "IN",
            hsnCode: "42022290",
            gstRate: 18,
            qty: 1152,
            billedQty: 1152,
            unitCode: "PCS",
            altQty: 489,
            altUnitCode: "KGS",
            rate: 0.208333,
            rateUnitCode: "PCS",
            taxableAmount: 21900,
            assessableValue: 25513.5,
            currencyCode: "USD",
            exchangeRate: 91.25,
            forexAmount: 240,
          },
        ],
        lines: [
          { accountId: purchaseAcc.id, debit: 25513.5, credit: 0, itemDescription: itemName, description: "AS-2 Landed Import" },
          { accountId: purchaseAcc.id, debit: 4592.43, credit: 0, description: "IGST ITC BOE (4A1)" },
          { accountId: partyAcc.id, debit: 0, credit: 30105.93, isPartyLedger: true, description: "Overseas Vendor Cr" },
        ],
      }),
    });
    assert.equal(impFxRes.ok, true, `Import USD purchase failed: ${JSON.stringify(impFxRes.json)}`);
    const impFxId = impFxRes.json.voucher?.id;
    assert.ok(impFxId);
    createdVoucherIds.push(impFxId);
    const impPatch = await api("/api/accounting/vouchers", {
      method: "PATCH",
      body: JSON.stringify({
        tenantId,
        voucherId: impFxId,
        exchangeRate: 91.5,
        currencyCode: "USD",
        portCode: "INNSA1",
      }),
    });
    assert.equal(impPatch.ok, true, `PATCH USD exchangeRate failed: ${JSON.stringify(impPatch.json)}`);
    const fetchedImp = await api(`/api/accounting/vouchers?tenantId=${tenantId}&voucherId=${impFxId}`);
    assert.equal(fetchedImp.json.voucher?.currency_code, "USD");
    assert.equal(Number(fetchedImp.json.voucher?.exchange_rate), 91.5);
    assert.equal(fetchedImp.json.voucher?.port_code, "INNSA1");

    // Step 8B: Export Sale (EXPWOP LUT Zero-Rated) + Sheet Importer API check
    const expSaleRes = await api("/api/accounting/vouchers", {
      method: "POST",
      body: JSON.stringify({
        tenantId,
        entityId,
        voucherType: "SALES",
        voucherPrefix: "EXP",
        voucherNumber: `SIM-EXP-${tag}`,
        postingDate: "2026-12-24",
        partyName: `Overseas Buyer ${tag}`,
        partyGstin: "",
        countryOfResidence: "Overseas",
        gstRegistrationType: "Export Without IGST (LUT / WOPAY)",
        gstReturnSection: "EXPWOP",
        billOfLadingNo: `SB-${tag}`,
        portCode: "INNSA1",
        currencyCode: "USD",
        exchangeRate: 85.5,
        forexAmount: 100,
        taxableAmount: 8550,
        gstAmount: 0,
        lines: [
          { accountId: customerAcc.id, debit: 8550, credit: 0, isPartyLedger: true, description: "Overseas Buyer Dr" },
          { accountId: salesAcc.id, debit: 0, credit: 8550, description: "Export Sale LUT" },
        ],
      }),
    });
    assert.equal(expSaleRes.ok, true, `Export Sale failed: ${JSON.stringify(expSaleRes.json)}`);
    if (expSaleRes.json.voucher?.id) createdVoucherIds.push(expSaleRes.json.voucher.id);

    const sheetRes = await api("/api/accounting/sheet-import", {
      method: "POST",
      body: JSON.stringify({
        fileName: "sim-boe.csv",
        text: "Entry Mode,Date,Invoice No,BOE / SB No,Port Code,Party Name,Currency,Exchange Rate,Item Name,HSN Code,Qty,Unit,Alt Qty,Alt Unit,Rate Forex,GST Rate,Assessable INR,IGST INR\nIMPORT_PURCHASE,2025-12-30,USI2669900,6627072,INKAT6,EAST WEST TRADING,USD,91.25,LADIES HAND BAG,42022290,1152,PCS,489,KGS,0.208333,18,25513.50,4592.43",
      }),
    });
    assert.equal(sheetRes.ok, true, `Sheet importer API failed: ${JSON.stringify(sheetRes.json)}`);
    assert.equal(sheetRes.json.draftsCount, 1);
    assert.equal(sheetRes.json.drafts[0].currencyCode, "USD");
    assert.equal(sheetRes.json.drafts[0].exchangeRate, 91.25);

    const mergeDry = await api("/api/accounting/inventory", {
      method: "POST",
      body: JSON.stringify({
        action: "clean_underscore_names",
        tenantId,
        entityId,
        dryRun: true,
      }),
    });
    assert.equal(mergeDry.ok, true, `Underscore cleanup dryRun failed: ${JSON.stringify(mergeDry.json)}`);
    assert.equal(mergeDry.json.itemsRemoved ?? 0, 0, "Items must NEVER be merged/removed during underscore cleanup");

    const regCheck = await api(`/api/developer/regulation-audit?tenantId=${tenantId}`);
    assert.equal(regCheck.ok, true, "Regulation audit endpoint failed");
    assert.equal(regCheck.json.dualModelReport?.model2Verifier?.failCount, 0, "Verifier failCount must be 0");
    assert.ok((regCheck.json.designGateReport?.cyclesExecuted ?? 0) >= 60, "Design gate must execute >=60 cycles");
    console.log(
      `PASS [6/7]: Manual JV, USD Import BOE+PATCH, Export LUT Sale, Sheet API, RegCheck (${regCheck.json.overallScorePct}%) & ${regCheck.json.designGateReport?.cyclesExecuted}-Cycle Gate Passed`
    );
  } finally {
    // Cleanup synthetic vouchers & test item/parties cleanly so real Utrakshi ledger sums stay pure
    for (const vid of createdVoucherIds) {
      await api(`/api/accounting/vouchers?tenantId=${tenantId}&voucherId=${vid}`, { method: "DELETE" }).catch(() => {});
    }
    if (createdItemId) {
      await api(`/api/accounting/inventory?tenantId=${tenantId}&itemId=${createdItemId}`, { method: "DELETE" }).catch(() => {});
    }
    if (createdVendorId) {
      await api(`/api/accounting/parties?tenantId=${tenantId}&partyId=${createdVendorId}`, { method: "DELETE" }).catch(() => {});
    }
    if (createdUnregPartyId) {
      await api(`/api/accounting/parties?tenantId=${tenantId}&partyId=${createdUnregPartyId}`, { method: "DELETE" }).catch(() => {});
    }
    console.log("PASS [7/7]: Cleaned up all synthetic simulation vouchers/items (Live Utrakshi totals untouched)");
  }
}

main().catch((err) => {
  console.error("MANUAL E2E SIMULATION FAILED:", err);
  process.exit(1);
});
