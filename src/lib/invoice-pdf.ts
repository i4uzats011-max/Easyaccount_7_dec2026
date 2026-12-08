import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

export type InvoiceFormatId = "modern" | "classic" | "thermal" | "minimal";

export interface PdfInvoiceData {
  format: InvoiceFormatId;
  docTitle: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  sellerName: string;
  sellerCode: string;
  sellerGstin?: string | null;
  isGstActive: boolean;
  partyName: string;
  partyGstin?: string;
  partyPhone?: string;
  partyAddress?: string;
  partyState?: string;
  shipToName?: string;
  shipToAddress?: string;
  shipToGstin?: string;
  placeOfSupply: string;
  isInterState: boolean;
  items: Array<{
    name: string;
    hsnCode: string;
    qty: number;
    unit: string;
    rate: number;
    gstPct: number;
    taxable: number;
    taxAmt: number;
    total: number;
  }>;
  additionalLedgers: Array<{
    name: string;
    kind: "CHARGE" | "DISCOUNT";
    amount: number;
    gstPct: number;
    taxAmt: number;
  }>;
  subtotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  roundOff: number;
  grandTotal: number;
  amountInWords: string;
  notes?: string;
  vehicleNo?: string;
  lrNo?: string;
  fromPincode?: string;
  toPincode?: string;
  distanceKm?: number | null;
  ewayBillNo?: string;
  bankDetails?: string;
  terms?: string;
}

const ACCENT_RGB: Record<InvoiceFormatId, [number, number, number]> = {
  modern: [76, 60, 206],   // myBillBook Indigo (#4c3cce)
  classic: [30, 58, 138],  // Royal Navy
  thermal: [15, 23, 42],   // Slate Ink
  minimal: [31, 41, 55],   // Charcoal Minimal
};

export function downloadBeautifulInvoicePdf(data: PdfInvoiceData) {
  if (data.format === "thermal") {
    generateThermalReceiptPdf(data);
    return;
  }

  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const accent = ACCENT_RGB[data.format] ?? ACCENT_RGB.modern;
  const pageWidth = doc.internal.pageSize.getWidth();
  const fmt = (n: number) =>
    n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // Top Header Banner
  doc.setFillColor(accent[0], accent[1], accent[2]);
  doc.rect(0, 0, pageWidth, 28, "F");

  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text(data.sellerName || "Business Enterprise", 14, 12);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  const sellerMeta = data.isGstActive
    ? `GSTIN: ${data.sellerGstin || "Active"}  |  Code: ${data.sellerCode}`
    : `Non-GST Composition / Regular  |  Code: ${data.sellerCode}`;
  doc.text(sellerMeta, 14, 18);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.text(data.docTitle.toUpperCase(), pageWidth - 14, 12, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.text(`No: ${data.invoiceNumber}`, pageWidth - 14, 18, { align: "right" });
  doc.text(`Date: ${data.invoiceDate}   |   Due: ${data.dueDate}`, pageWidth - 14, 23, {
    align: "right",
  });

  // Bill To & Ship To Cards
  doc.setTextColor(30, 41, 59);
  doc.setDrawColor(226, 232, 240);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(14, 34, 88, 30, 2, 2, "FD");
  doc.roundedRect(108, 34, 88, 30, 2, 2, "FD");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(accent[0], accent[1], accent[2]);
  doc.text("BILL TO", 18, 40);
  doc.text("SHIP TO / PLACE OF SUPPLY", 112, 40);

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(10);
  doc.text(data.partyName || "Cash / Walk-in Customer", 18, 46, { maxWidth: 80 });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  const billLines = [
    data.isGstActive ? `GSTIN: ${data.partyGstin || "Unregistered"}` : "Category: Regular Party",
    data.partyPhone ? `Ph: ${data.partyPhone}` : "",
    data.partyAddress || data.partyState || "",
  ].filter(Boolean);
  doc.text(billLines.slice(0, 3), 18, 51, { maxWidth: 80 });

  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.text(data.shipToName || data.partyName || "Same as Buyer", 112, 46, { maxWidth: 80 });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  const shipLines = [
    `Place of Supply: ${data.placeOfSupply}`,
    data.shipToAddress || data.partyAddress || "Delivery at Buyer Address",
    [
      data.fromPincode && data.toPincode
        ? `PIN: ${data.fromPincode} -> ${data.toPincode}${data.distanceKm ? ` (${data.distanceKm} km)` : ""}`
        : "",
      data.vehicleNo ? `Veh: ${data.vehicleNo}` : "",
      data.lrNo ? `LR: ${data.lrNo}` : "",
      data.ewayBillNo ? `EWB: ${data.ewayBillNo}` : "",
    ]
      .filter(Boolean)
      .join(" | "),
  ].filter(Boolean);
  doc.text(shipLines.slice(0, 3), 112, 51, { maxWidth: 80 });

  // Itemized Table
  const tableRows = data.items.map((it, idx) => [
    String(idx + 1),
    it.name + (it.hsnCode && data.isGstActive ? `\nHSN: ${it.hsnCode}` : ""),
    `${it.qty} ${it.unit}`,
    `Rs ${fmt(it.rate)}`,
    data.isGstActive ? `${it.gstPct}%\n(Rs ${fmt(it.taxAmt)})` : "0%",
    `Rs ${fmt(it.total)}`,
  ]);

  for (const add of data.additionalLedgers) {
    const sign = add.kind === "DISCOUNT" ? "-" : "+";
    tableRows.push([
      "•",
      `${add.name} (${add.kind === "DISCOUNT" ? "Discount" : "Additional Ledger"})`,
      "1",
      `${sign} Rs ${fmt(add.amount)}`,
      data.isGstActive && add.gstPct > 0 ? `${add.gstPct}%\n(Rs ${fmt(add.taxAmt)})` : "-",
      `${sign} Rs ${fmt(add.amount + add.taxAmt)}`,
    ]);
  }

  autoTable(doc, {
    startY: 70,
    head: [["#", "Item / Service & Description", "Qty", "Rate", "Tax", "Amount"]],
    body: tableRows,
    theme: "grid",
    headStyles: {
      fillColor: accent,
      textColor: [255, 255, 255],
      fontStyle: "bold",
      fontSize: 8.5,
    },
    bodyStyles: {
      fontSize: 8.5,
      textColor: [30, 41, 59],
      cellPadding: 3,
    },
    columnStyles: {
      0: { halign: "center", cellWidth: 10 },
      1: { halign: "left", cellWidth: 74 },
      2: { halign: "right", cellWidth: 22 },
      3: { halign: "right", cellWidth: 26 },
      4: { halign: "right", cellWidth: 24 },
      5: { halign: "right", cellWidth: 26, fontStyle: "bold" },
    },
    margin: { left: 14, right: 14 },
  });

  const finalY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 120) + 6;

  // Bottom 2 Columns: Notes & Bank (Left) | Summary Totals (Right)
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(14, finalY, 102, 46, 2, 2, "FD");
  doc.roundedRect(120, finalY, 76, 46, 2, 2, "FD");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(accent[0], accent[1], accent[2]);
  doc.text("AMOUNT IN WORDS", 18, finalY + 6);
  doc.setFont("helvetica", "normal");
  doc.setTextColor(15, 23, 42);
  doc.text(data.amountInWords, 18, finalY + 11, { maxWidth: 94 });

  if (data.notes) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.text("Notes:", 18, finalY + 23);
    doc.setFont("helvetica", "normal");
    doc.text(data.notes, 18, finalY + 27, { maxWidth: 94 });
  }

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    data.terms || "1. Goods once sold will not be taken back. 2. Subject to local jurisdiction.",
    18,
    finalY + 38,
    { maxWidth: 94 }
  );

  // Totals right card
  let ry = finalY + 7;
  const drawTotalRow = (label: string, val: string, bold = false) => {
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(bold ? 10 : 8.5);
    doc.setTextColor(bold ? accent[0] : 51, bold ? accent[1] : 65, bold ? accent[2] : 85);
    doc.text(label, 124, ry);
    doc.text(val, 192, ry, { align: "right" });
    ry += bold ? 7 : 5.5;
  };

  drawTotalRow("Taxable Subtotal", `Rs ${fmt(data.subtotal)}`);
  if (data.isGstActive) {
    if (data.isInterState) {
      drawTotalRow("IGST", `Rs ${fmt(data.igstTotal)}`);
    } else {
      drawTotalRow("CGST", `Rs ${fmt(data.cgstTotal)}`);
      drawTotalRow("SGST", `Rs ${fmt(data.sgstTotal)}`);
    }
  }
  if (Math.abs(data.roundOff) > 0.001) {
    drawTotalRow("Round Off", `Rs ${data.roundOff.toFixed(2)}`);
  }
  doc.setDrawColor(203, 213, 225);
  doc.line(124, ry - 2, 192, ry - 2);
  ry += 3;
  drawTotalRow("GRAND TOTAL", `Rs ${fmt(data.grandTotal)}`, true);

  // Signatory Footer
  const sigY = Math.min(finalY + 60, 275);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text("Generated via EasyAccount ERP Cloud (myBillBook Edition)", 14, sigY + 6);
  doc.setFont("helvetica", "bold");
  doc.setTextColor(15, 23, 42);
  doc.text(`For ${data.sellerName}`, 196, sigY, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.text("Authorized Signatory", 196, sigY + 10, { align: "right" });

  const safeNum = (data.invoiceNumber || "INVOICE").replace(/[^a-zA-Z0-9_-]/g, "_");
  doc.save(`${safeNum}.pdf`);
}

function generateThermalReceiptPdf(data: PdfInvoiceData) {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: [80, 210] });
  const fmt = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  let y = 10;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text(data.sellerName, 40, y, { align: "center", maxWidth: 72 });
  y += 5;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  if (data.isGstActive && data.sellerGstin) {
    doc.text(`GSTIN: ${data.sellerGstin}`, 40, y, { align: "center" });
    y += 4;
  }
  doc.text(`${data.docTitle} • ${data.invoiceNumber}`, 40, y, { align: "center" });
  y += 4;
  doc.text(`Date: ${data.invoiceDate} | Party: ${data.partyName}`, 40, y, { align: "center", maxWidth: 72 });
  if (data.fromPincode && data.toPincode) {
    y += 4;
    doc.text(
      `PIN: ${data.fromPincode} -> ${data.toPincode} (${data.distanceKm || 0} km)`,
      40,
      y,
      { align: "center", maxWidth: 72 }
    );
  }
  y += 5;
  doc.line(4, y, 76, y);
  y += 4;

  for (const it of data.items) {
    doc.setFont("helvetica", "bold");
    doc.text(it.name.slice(0, 32), 4, y);
    y += 3.5;
    doc.setFont("helvetica", "normal");
    doc.text(`${it.qty} ${it.unit} x ${fmt(it.rate)}`, 4, y);
    doc.text(`Rs ${fmt(it.total)}`, 76, y, { align: "right" });
    y += 4.5;
  }

  for (const add of data.additionalLedgers) {
    const sign = add.kind === "DISCOUNT" ? "-" : "+";
    doc.text(add.name.slice(0, 24), 4, y);
    doc.text(`${sign} Rs ${fmt(add.amount + add.taxAmt)}`, 76, y, { align: "right" });
    y += 4;
  }

  doc.line(4, y, 76, y);
  y += 5;
  if (data.isGstActive) {
    doc.text(
      data.isInterState ? `IGST: Rs ${fmt(data.igstTotal)}` : `CGST+SGST: Rs ${fmt(data.cgstTotal + data.sgstTotal)}`,
      4,
      y
    );
    y += 4;
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text("TOTAL", 4, y);
  doc.text(`Rs ${fmt(data.grandTotal)}`, 76, y, { align: "right" });
  y += 8;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.text("Thank you for your business!", 40, y, { align: "center" });

  const safeNum = (data.invoiceNumber || "POS-BILL").replace(/[^a-zA-Z0-9_-]/g, "_");
  doc.save(`${safeNum}_POS.pdf`);
}
