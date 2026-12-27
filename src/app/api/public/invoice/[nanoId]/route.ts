import { NextResponse, connection } from "next/server";
import { eq } from "drizzle-orm";
import { db, entities, voucherInventoryLines, vouchers } from "@/db";
import { ensureErpSchemaReady } from "@/lib/accounting";
import { parseEntityFeatures } from "@/lib/features";
import { isValidNanoId } from "@/lib/nanoid";

export async function GET(
  _request: Request,
  context: { params: Promise<{ nanoId: string }> }
) {
  await connection();
  const { nanoId } = await context.params;
  if (!isValidNanoId(nanoId)) {
    return NextResponse.json({ error: "Invalid invoice link ID" }, { status: 400 });
  }

  await ensureErpSchemaReady();

  const [v] = await db
    .select()
    .from(vouchers)
    .where(eq(vouchers.public_share_id, nanoId.trim()))
    .limit(1);

  if (!v || v.status !== "POSTED") {
    return NextResponse.json({ error: "Invoice not found or not yet finalized" }, { status: 404 });
  }

  const [[ent], invLines] = await Promise.all([
    db.select().from(entities).where(eq(entities.id, v.entity_id)).limit(1),
    db.select().from(voucherInventoryLines).where(eq(voucherInventoryLines.voucher_id, v.id)),
  ]);

  if (!ent) {
    return NextResponse.json({ error: "Issuer profile unavailable" }, { status: 404 });
  }

  const flags = parseEntityFeatures(ent.feature_flags, ent.is_gst_registered);
  const cfg = flags.invoiceFormatConfig ?? {};

  // Publicly return ONLY non-sensitive invoice & seller display data (no tenant IDs, no credentials, no private notes)
  const shareBank = cfg.companyQrIncludeBank !== false && cfg.showBankDetails !== false;
  const shareUpi = cfg.companyQrIncludeUpi !== false;
  const shareContact = cfg.companyQrIncludeContact !== false;

  return NextResponse.json({
    schema: "MYACC1_PUBLIC",
    nanoId: v.public_share_id,
    company: {
      name: ent.name,
      companyCode: ent.company_code,
      tagline: cfg.companyTagline || "",
      gstin: ent.is_gst_registered ? ent.gstin || "" : "",
      pan: cfg.companyPan || ent.pan_number || (ent.gstin && ent.gstin.length === 15 ? ent.gstin.slice(2, 12) : ""),
      address: ent.address || "",
      pincode: ent.pincode || "",
      stateCode: ent.state_code || "",
      isGstRegistered: ent.is_gst_registered,
      phone: shareContact ? cfg.companyPhone || "" : "",
      email: shareContact ? cfg.companyEmail || "" : "",
      website: shareContact ? cfg.companyWebsite || "" : "",
      udyamNo: shareContact ? cfg.companyUdyamNo || "" : "",
      logoDataUrl: cfg.showLogo !== false ? flags.logoDataUrl || cfg.logoDataUrl || "" : "",
      logoPosition: cfg.logoPosition || "LEFT",
      signatureDataUrl: cfg.showSignature !== false ? flags.signatureDataUrl || "" : "",
      bankHolderName: shareBank ? cfg.bankHolderName || ent.name : "",
      bankName: shareBank ? cfg.bankName || "" : "",
      bankAccountNo: shareBank ? cfg.bankAccountNo || "" : "",
      bankIfsc: shareBank ? cfg.bankIfsc || "" : "",
      bankBranch: shareBank ? cfg.bankBranch || "" : "",
      upiId: shareUpi ? cfg.upiId || "" : "",
      upiPayeeName: shareUpi ? cfg.upiPayeeName || ent.name : "",
      upiLockInvoiceAmount: cfg.upiLockInvoiceAmount !== false,
      upiNotePrefix: cfg.upiNotePrefix || "Inv",
    },
    designConfig: {
      defaultTemplateId: cfg.defaultTemplateId || "ornate_gold_mybill",
      accentHex: cfg.accentHex || "",
      darkHex: cfg.darkHex || "",
      softBgHex: cfg.softBgHex || "",
      pageBgHex: cfg.pageBgHex || "",
      borderColorHex: cfg.borderColorHex || "",
      backgroundTheme: cfg.backgroundTheme || "clean_white",
      backgroundImageDataUrl: cfg.backgroundImageDataUrl || "",
      backgroundImageOpacity: cfg.backgroundImageOpacity ?? 0.12,
      watermarkText: cfg.watermarkText || "",
      watermarkOpacity: cfg.watermarkOpacity ?? 0.08,
      watermarkUseLogo: Boolean(cfg.watermarkUseLogo),
      borderStyle: cfg.borderStyle || "thin_solid",
      copyBadge: cfg.copyBadge || "ORIGINAL FOR RECIPIENT",
      headerSubTitle: cfg.headerSubTitle || "",
      footerDeclaration: cfg.footerDeclaration || "",
      showHsnSummary: cfg.showHsnSummary !== false,
      showBankDetails: cfg.showBankDetails !== false,
      showSignature: cfg.showSignature !== false,
      showLogo: cfg.showLogo !== false,
      showBalanceLines: cfg.showBalanceLines ?? false,
      showReverseChargeLine: cfg.showReverseChargeLine ?? false,
      showQrEinvoice: cfg.showQrEinvoice ?? true,
      showQrEway: cfg.showQrEway ?? true,
      showQrPayment: cfg.showQrPayment ?? true,
      showQrCompanyInfo: cfg.showQrCompanyInfo ?? true,
      qrPosEinvoice: cfg.qrPosEinvoice || "TOP_RIGHT",
      qrPosEway: cfg.qrPosEway || "FOOTER_LEFT",
      qrPosPayment: cfg.qrPosPayment || "FOOTER_CENTER",
      qrPosCompanyInfo: cfg.qrPosCompanyInfo || "FOOTER_RIGHT",
      qrSizeMm: cfg.qrSizeMm ?? 22,
      defaultEwayFormat: cfg.defaultEwayFormat || "nic_portal",
    },
    invoice: {
      voucherType: v.voucher_type,
      invoiceNumber: v.voucher_number,
      invoiceDate: v.posting_date,
      effectiveDate: v.effective_date || v.posting_date,
      dueDate: v.due_date || v.posting_date,
      partyName: v.party_name || "Customer",
      partyGstin: v.party_gstin || "",
      placeOfSupply: v.place_of_supply || "",
      gstRegistrationType: v.gst_registration_type || "Regular",
      currencyCode: v.currency_code || "INR",
      exchangeRate: Number(v.exchange_rate || 1),
      taxableAmount: Number(v.taxable_amount || 0),
      cgstAmount: Number(v.cgst_amount || 0),
      sgstAmount: Number(v.sgst_amount || 0),
      igstAmount: Number(v.igst_amount || 0),
      cessAmount: Number(v.cess_amount || 0),
      roundOffAmount: Number(v.round_off_amount || 0),
      totalAmount: Number(v.total_amount || 0),
      paidAmount: Number(v.paid_amount || 0),
      isRcm: v.is_rcm,
      ewayBillNo: v.eway_bill_no || "",
      ewayDate: v.eway_date || "",
      ewayValidUntil: v.eway_valid_until || "",
      ewayQrPayload: v.eway_qr_payload || "",
      vehicleNo: v.vehicle_no || "",
      transporterName: v.transporter_name || "",
      transporterId: v.transporter_id || "",
      fromPincode: v.from_pincode || "",
      toPincode: v.to_pincode || "",
      distanceKm: v.distance_km ?? 0,
      irnNo: v.irn_no || "",
      irnAckNo: v.irn_ack_no || "",
      irnAckDate: v.irn_ack_date || "",
      irnSignedQr: v.irn_signed_qr || "",
      items: invLines.map((il) => {
        const taxable = Number(il.taxable_amount || 0);
        const gstPct = Number(il.gst_rate || 0);
        const taxAmt = Number(((taxable * gstPct) / 100).toFixed(2));
        const cleanName = String(il.item_name || "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, "").trim();
        const cleanUnit =
          String(il.unit_code || "")
            .replace(/[\u0000-\u001F\u007F]+/g, "")
            .replace(/\bnot applicable\b/gi, "")
            .trim() || "NOS";
        return {
          name: cleanName,
          hsnCode: il.hsn_code || "",
          qty: Number(il.qty || 0),
          unit: cleanUnit,
          rate: Number(il.rate || 0),
          gstPct,
          taxable,
          taxAmt,
          total: Number((taxable + taxAmt).toFixed(2)),
        };
      }),
    },
  });
}
