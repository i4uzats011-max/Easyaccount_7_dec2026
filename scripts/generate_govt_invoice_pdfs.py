#!/usr/bin/env python3
"""
Generates government-prescribed Indian statutory invoice & document PDF templates
(using PyMuPDF — zero external dependencies, zero client PII) for balanced anti-overfit
PyTorch multi-modal training AND writes structured JSON specs into training_corpus/govt_invoice_formats/.

Covers:
  1. CGST Rule 46 Tax Invoice (Intra-State CGST+SGST)
  2. CGST Rule 46 Tax Invoice (Inter-State IGST)
  3. CGST Rule 49 Bill of Supply (Exempt / Composition)
  4. GST Rule 46 Export / Table 6A (LUT / EXPWOP, USD Dual Currency)
  5. GST Rule 46 Export / SEZ With Payment (EXPWP, IGST Refundable)
  6. CGST Sec 34 Credit Note / Debit Note (CDNR w/ Original Inv Ref)
  7. CGST Rule 31(3)(f) RCM Self-Invoice (GTA 5% / Legal Advocate)
  8. NIC E-Invoice IRP v1.1 (IRN 64-char hash, Ack No/Date, E-Way Part-A/B)
  9. Customs ICEGATE Bill of Entry (BOE No/Date, Port Code, Assessable Value, BCD/SWS/IGST)
 10. Income Tax Act TDS Vendor Bill (Sec 194C / 194J / 194I / 194Q / MSME Udyam 43B(h))
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import fitz  # PyMuPDF

GOVT_TEMPLATES = [
    {
        "slug": "gst_rule46_b2b_intra",
        "title": "TAX INVOICE (CGST RULE 46 - INTRA-STATE B2B)",
        "schema": {"law": "CGST Rule 46", "section": "B2B", "taxMode": "CGST+SGST", "slabs": [0, 3, 5, 18, 40]},
        "lines": [
            "TAX INVOICE (Original for Recipient) - CGST Rule 46",
            "Supplier: SAMPLE TRADING PVT LTD   GSTIN: 07AABCU9603R1ZM",
            "Place of Supply: 07-Delhi   Reverse Charge: No",
            "Invoice No: INV-2627-0101   Invoice Date: 15-Nov-2026",
            "Buyer: DEMO ENTERPRISES LLP   GSTIN: 07AADCD1234F1Z2",
            "S.No  Description           HSN       Qty  Unit   Rate      Taxable     CGST 9%   SGST 9%   Total",
            "1     Industrial Valve      84818090  10   NOS    1000.00   10000.00    900.00    900.00    11800.00",
            "2     Control Starter Kit   85369090  5    PCS    2000.00   10000.00    900.00    900.00    11800.00",
            "Total Taxable Value: 20000.00   CGST: 1800.00   SGST: 1800.00   Grand Total: 23600.00",
        ],
    },
    {
        "slug": "gst_rule46_b2b_inter_igst",
        "title": "TAX INVOICE (CGST RULE 46 - INTER-STATE IGST)",
        "schema": {"law": "CGST Rule 46", "section": "B2B", "taxMode": "IGST", "pos": "27-Maharashtra"},
        "lines": [
            "TAX INVOICE - INTER-STATE SUPPLY (CGST Rule 46)",
            "Supplier: SAMPLE INDUSTRIES PVT LTD   GSTIN: 07AABCU9603R1ZM",
            "Place of Supply: 27-Maharashtra   Reverse Charge: No",
            "Invoice No: INT-2627-0205   Invoice Date: 20-Nov-2026",
            "Buyer: MUMBAI DISTRIBUTORS   GSTIN: 27BBBCD5678G1Z9",
            "Description             HSN       Qty  Unit   Rate      Taxable     IGST 18%  Total",
            "Precision Bearing Set   84821011  20   SET    1500.00   30000.00    5400.00   35400.00",
            "Taxable Total: 30000.00   IGST: 5400.00   Invoice Total: 35400.00",
        ],
    },
    {
        "slug": "gst_rule49_bill_of_supply",
        "title": "BILL OF SUPPLY (CGST RULE 49 - EXEMPT / COMPOSITION)",
        "schema": {"law": "CGST Rule 49", "section": "NIL/COMP", "taxMode": "EXEMPT"},
        "lines": [
            "BILL OF SUPPLY - CGST Rule 49 (Composition / Exempt Supply)",
            "Supplier: SAMPLE COMPOSITE TRADERS   GSTIN: 09CCCPD9012H1Z1",
            "Not eligible to collect tax on supplies",
            "Bill No: BOS-2627-0014   Date: 10-Nov-2026",
            "Buyer: LOCAL RETAIL STORE   State: 09-Uttar Pradesh",
            "Description             HSN       Qty  Unit   Rate      Total",
            "Exempt Agro Produce     10063020  50   KGS    80.00     4000.00",
            "Total Bill of Supply Value: 4000.00",
        ],
    },
    {
        "slug": "gst_export_table6a_lut_expwop",
        "title": "EXPORT INVOICE - TABLE 6A LUT (EXPWOP)",
        "schema": {"law": "CGST Rule 46 / Table 6A", "section": "EXPWOP", "currency": "USD"},
        "lines": [
            "EXPORT COMMERCIAL INVOICE (Supply Under LUT Without IGST - EXPWOP)",
            "Exporter: SAMPLE EXPORTS INDIA   GSTIN: 07AABCU9603R1ZM",
            "LUT ARN: AD0704260012345   Shipping Bill No: 9876543   Port Code: INNSA1",
            "Invoice No: EXP-2627-0009   Invoice Date: 12-Nov-2026   Currency: USD   Exch Rate: 85.00",
            "Consignee: GLOBAL BUYER INC   Country: USA   Place of Supply: 96-Foreign Country",
            "Item Description        HSN       Qty  Unit   FX Rate   USD Amount   INR Value",
            "Auto Control Assembly   87089900  100  PCS    12.50     1250.00      106250.00",
            "Total Invoice Value USD: 1250.00   INR Taxable: 106250.00   IGST: 0.00",
        ],
    },
    {
        "slug": "gst_export_sez_with_igst_expwp",
        "title": "EXPORT / SEZ INVOICE WITH IGST (EXPWP / SEZWP)",
        "schema": {"law": "CGST Rule 46 / Table 6A", "section": "EXPWP", "taxMode": "IGST_REFUNDABLE"},
        "lines": [
            "TAX INVOICE - EXPORT WITH PAYMENT OF IGST (EXPWP / SEZWP)",
            "Exporter: SAMPLE EXPORTS INDIA   GSTIN: 07AABCU9603R1ZM",
            "Shipping Bill No: 7654321   SB Date: 18-Nov-2026   Port Code: INDEL4",
            "Invoice No: SEZ-2627-0022   Invoice Date: 18-Nov-2026",
            "Buyer: SEZ UNIT TECH LTD   GSTIN: 24DDDDE3456J1Z7   POS: 24-Gujarat",
            "Item Description     HSN       Qty  Unit   Rate      Taxable     IGST 18%   Total",
            "Optical Fiber Unit   85176290  10   NOS    5000.00   50000.00    9000.00    59000.00",
            "Total Taxable: 50000.00   Refundable IGST: 9000.00   Total: 59000.00",
        ],
    },
    {
        "slug": "gst_sec34_credit_debit_note",
        "title": "CREDIT NOTE / DEBIT NOTE (CGST SEC 34 - CDNR)",
        "schema": {"law": "CGST Sec 34 / IRP RefDtls", "section": "CDNR", "requiresOrigInv": True},
        "lines": [
            "CREDIT NOTE (Sec 34 CGST Act) - SALES RETURN / RATE DIFFERENCE",
            "Supplier: SAMPLE TRADING PVT LTD   GSTIN: 07AABCU9603R1ZM",
            "Note No: CN-2627-0005   Note Date: 25-Nov-2026",
            "Original Invoice No: INV-2627-0101   Original Invoice Date: 15-Nov-2026",
            "Buyer: DEMO ENTERPRISES LLP   GSTIN: 07AADCD1234F1Z2   POS: 07-Delhi",
            "Description          HSN       Qty  Unit   Rate      Taxable     CGST 9%   SGST 9%   Total",
            "Industrial Valve     84818090  2    NOS    1000.00   2000.00     180.00    180.00    2360.00",
            "Total Credit Note Taxable: 2000.00   GST Reversal: 360.00   Grand Total: 2360.00",
        ],
    },
    {
        "slug": "gst_rcm_self_invoice",
        "title": "RCM SELF-INVOICE (CGST SEC 31(3)(f) - GTA / LEGAL)",
        "schema": {"law": "CGST Sec 9(3) & 31(3)(f)", "section": "B2B_RCM", "rcm": True},
        "lines": [
            "TAX INVOICE - REVERSE CHARGE MECHANISM (RCM SELF-INVOICE)",
            "Recipient: SAMPLE TRADING PVT LTD   GSTIN: 07AABCU9603R1ZM",
            "Supplier (Unregistered GTA): SAMPLE FREIGHT CARRIERS   PAN: ABCPX1234Z",
            "Invoice No: RCM-2627-0003   Invoice Date: 19-Nov-2026   Reverse Charge: Yes",
            "Description                  SAC      Qty  Unit  Rate       Taxable    IGST 5%   Total",
            "Road Freight Transport GTA   996511   1    JOB   45000.00   45000.00   2250.00   45000.00",
            "Tax Payable Under RCM (Cash): 2250.00   TDS u/s 194C (1% Ind): 450.00",
        ],
    },
    {
        "slug": "nic_einvoice_irp_v11_eway",
        "title": "NIC E-INVOICE IRP v1.1 & E-WAY BILL v1.0.0621",
        "schema": {"law": "IRP v1.1 & EWB v1.0.0621", "section": "B2B", "hasIrn": True, "hasEwbPartA": True},
        "lines": [
            "e-INVOICE TAX INVOICE (IRP SCHEMA v1.1) - CGST Rule 48(4)",
            "IRN: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            "Ack No: 122600001234567   Ack Date: 21-Nov-2026",
            "Supplier: SAMPLE INDUSTRIES   GSTIN: 07AABCU9603R1ZM   PIN: 110039",
            "Buyer: METRO ENGINEERING      GSTIN: 06EEEFE9876K1Z5   PIN: 122001",
            "E-Way Bill Part-A Only   Transporter ID: 07AAACT1234M1Z1   Distance: 45 KM",
            "Invoice No: EINV-2627-0331   Date: 21-Nov-2026",
            "Item            HSN       Qty  Unit  Rate      Taxable     IGST 18%  Total",
            "Electric Motor  85015210  2    NOS   25000.00  50000.00    9000.00   59000.00",
            "Taxable: 50000.00   IGST: 9000.00   Total Invoice Value: 59000.00",
        ],
    },
    {
        "slug": "customs_icegate_boe",
        "title": "CUSTOMS BILL OF ENTRY (ICEGATE - IMPG)",
        "schema": {"law": "Customs Act 1962 Sec 46 / GSTR-2B IMPG", "section": "IMPG", "matchKeys": ["boeNo", "boeDate", "portCode", "taxable", "igst"]},
        "lines": [
            "BILL OF ENTRY FOR HOME CONSUMPTION (ICEGATE IMPORT - IMPG)",
            "Port Code: INCML6   Bill of Entry No: 5303982   BOE Date: 27-Nov-2026",
            "Importer: SAMPLE IMPORTS PVT LTD   GSTIN: 07AABCU9603R1ZM",
            "Supplier Invoice No: USI3326877   Currency: USD   Exch Rate: 84.95",
            "HSN Code    Description             Qty    Unit  Assessable Value   BCD 7.5%  SWS 10%  IGST 18%",
            "85369090    Electrical Components   1000   PCS   927144.44          69535.83  6953.58  166886.00",
            "Total Assessable Value: 927144.44   IGST Recoverable ITC: 166886.00   Total Duty: 243375.41",
        ],
    },
    {
        "slug": "income_tax_tds_msme_vendor",
        "title": "VENDOR TAX INVOICE WITH TDS (194C/194J/194Q) & MSME 43B(h)",
        "schema": {"law": "ITA 2025 Sec 393 / 194Q / 194C / 194J / Sec 43B(h)", "section": "TDS_MSME"},
        "lines": [
            "TAX INVOICE - PROFESSIONAL & GOODS SUPPLY (TDS & MSME 43B(h))",
            "Vendor: SAMPLE CONSULTANTS PVT LTD   GSTIN: 07AAACS5678L1Z3   PAN: AAACS5678L",
            "MSME Udyam No: UDYAM-DL-06-0021015   Type: Micro   Activity: Services (45-Day 43B(h))",
            "Invoice No: PRO-2627-0088   Invoice Date: 22-Nov-2026   Due Date: 05-Jan-2027",
            "SAC / HSN   Description                 Qty  Unit  Taxable     CGST 9%   SGST 9%   Total",
            "998222      Statutory Audit & Advisory  1    JOB   75000.00    6750.00   6750.00   88500.00",
            "Total Taxable: 75000.00   GST: 13500.00   Gross Total: 88500.00",
            "TDS u/s 194J(b) @ 10% on 75000.00 = 7500.00   Net Payable: 81000.00",
        ],
    },
]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pdf-dir", required=True)
    ap.add_argument("--schema-dir", required=True)
    args = ap.parse_args()

    pdf_dir = Path(args.pdf_dir)
    schema_dir = Path(args.schema_dir)
    pdf_dir.mkdir(parents=True, exist_ok=True)
    schema_dir.mkdir(parents=True, exist_ok=True)

    for tpl in GOVT_TEMPLATES:
        doc = fitz.open()
        page = doc.new_page(width=595, height=842)
        y = 54
        page.insert_text((36, y), tpl["title"], fontsize=12, fontname="helv")
        y += 28
        for line in tpl["lines"]:
            page.insert_text((36, y), line, fontsize=9, fontname="cour")
            y += 20
        doc.save(str(pdf_dir / f"{tpl['slug']}.pdf"))
        doc.close()

        (schema_dir / f"{tpl['slug']}.json").write_text(
            json.dumps({"slug": tpl["slug"], "title": tpl["title"], **tpl["schema"], "sampleLines": tpl["lines"]}, indent=2) + "\n",
            encoding="utf-8",
        )

    print(f"GENERATED {len(GOVT_TEMPLATES)} govt invoice PDFs -> {pdf_dir} and JSON schemas -> {schema_dir}")


if __name__ == "__main__":
    main()
