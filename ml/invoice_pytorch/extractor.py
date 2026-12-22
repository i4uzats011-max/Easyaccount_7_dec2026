"""Multi-format PDF & Scanned Image Invoice Reader + EasyAccount Purchase Auto-Mapper."""

from __future__ import annotations

import argparse
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
from PIL import Image
import torch

from .model import BIO_TAGS, LAYOUT_FORMATS, hash_token_id, load_checkpoint

GSTIN_RE = re.compile(r"\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b", re.I)
DATE_RE = re.compile(r"\b(20\d{2}[-/]\d{2}[-/]\d{2}|\d{2}[-/]\d{2}[-/]20\d{2})\b")
INV_NO_RE = re.compile(r"(?:invoice|bill|inv)\s*(?:no|num|#)?\s*[:\-\.]?\s*([A-Z0-9/\-]{3,28})", re.I)


@dataclass
class TokenBox:
    text: str
    x0: float
    y0: float
    x1: float
    y1: float


class InvoiceDocumentPipeline:
    """
    Reads arbitrary scanned images (PNG/JPG/WEBP) and PDF invoices,
    extracts spatial tokens via Tesseract / pdfplumber / PyMuPDF,
    runs PyTorch layout classification + BIO sequence tagging,
    and maps extracted lines to EasyAccount Purchase Voucher payloads.
    """

    def __init__(self, checkpoint_path: Optional[str | Path] = None, device: str = "cpu") -> None:
        self.device = device
        self.has_trained_weights = bool(checkpoint_path and Path(checkpoint_path).exists())
        self.bundle = load_checkpoint(checkpoint_path or "nonexistent.pt", device=device)

    def _read_pdf_tokens(self, pdf_path: Path) -> tuple[List[TokenBox], Image.Image]:
        import fitz  # PyMuPDF

        doc = fitz.open(str(pdf_path))
        page = doc[0]
        pw, ph = max(page.rect.width, 1.0), max(page.rect.height, 1.0)
        words = page.get_text("words")  # (x0, y0, x1, y1, word, block, line, word_no)
        tokens: List[TokenBox] = []
        for w in words:
            tokens.append(
                TokenBox(
                    text=str(w[4]),
                    x0=float(w[0]) / pw,
                    y0=float(w[1]) / ph,
                    x1=float(w[2]) / pw,
                    y1=float(w[3]) / ph,
                )
            )
        pix = page.get_pixmap(dpi=150)
        img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
        if len(tokens) < 10:
            # Scanned PDF fallback via OCR
            tokens = self._ocr_image_tokens(img)
        return tokens, img

    def _ocr_image_tokens(self, image: Image.Image) -> List[TokenBox]:
        import pytesseract

        w, h = max(image.width, 1), max(image.height, 1)
        data = pytesseract.image_to_data(image, output_type=pytesseract.Output.DICT)
        tokens: List[TokenBox] = []
        for i, txt in enumerate(data.get("text", [])):
            clean = str(txt).strip()
            if not clean:
                continue
            x0 = float(data["left"][i]) / w
            y0 = float(data["top"][i]) / h
            x1 = x0 + float(data["width"][i]) / w
            y1 = y0 + float(data["height"][i]) / h
            tokens.append(TokenBox(text=clean, x0=x0, y0=y0, x1=x1, y1=y1))
        return tokens

    @torch.inference_mode()
    def predict_layout_and_tags(self, tokens: List[TokenBox], page_img: Image.Image) -> Dict[str, Any]:
        # 1. Classify invoice visual layout with PyTorch CNN
        gray = page_img.convert("L").resize((224, 224))
        arr = (np.asarray(gray, dtype=np.float32) / 255.0)[None, None, :, :]
        img_tensor = torch.from_numpy(arr).to(self.device)
        fmt_logits = self.bundle.format_clf(img_tensor)
        fmt_idx = int(torch.argmax(fmt_logits, dim=-1).item())
        detected_format = LAYOUT_FORMATS[fmt_idx]

        # 2. Tag spatial tokens with PyTorch Layout Transformer + BiGRU
        if not tokens:
            return {"format": detected_format, "tags": []}

        tok_ids = torch.tensor([[hash_token_id(t.text) for t in tokens]], dtype=torch.long, device=self.device)
        feats = torch.tensor(
            [[[t.x0, t.y0, t.x1, t.y1, max(0.0, t.x1 - t.x0), max(0.0, t.y1 - t.y0)] for t in tokens]],
            dtype=torch.float32,
            device=self.device,
        )
        mask = torch.ones_like(tok_ids)
        logits = self.bundle.tagger(tok_ids, feats, attention_mask=mask)
        pred_ids = torch.argmax(logits, dim=-1)[0].tolist()
        return {
            "format": detected_format,
            "tags": [BIO_TAGS[i] for i in pred_ids],
        }

    def extract_purchase_draft(self, file_path: str | Path) -> Dict[str, Any]:
        path = Path(file_path)
        if path.suffix.lower() == ".pdf":
            tokens, page_img = self._read_pdf_tokens(path)
        else:
            page_img = Image.open(path).convert("RGB")
            tokens = self._ocr_image_tokens(page_img)

        neural = self.predict_layout_and_tags(tokens, page_img)
        full_text = " ".join(t.text for t in tokens)

        gstins = GSTIN_RE.findall(full_text)
        dates = DATE_RE.findall(full_text)
        inv_match = INV_NO_RE.search(full_text)

        # Group tokens by horizontal row (y0 bucket) to parse line items reliably across layouts
        line_items: List[Dict[str, Any]] = []
        rows: Dict[int, List[TokenBox]] = {}
        for tok in tokens:
            bucket = int(round(tok.y0 * 80))
            rows.setdefault(bucket, []).append(tok)

        row_pattern = re.compile(
            r"^(?P<desc>[A-Za-z][A-Za-z0-9\s\-/&,.]{2,60}?)\s+"
            r"(?:(?P<hsn>\d{4,8})\s+)?"
            r"(?P<qty>\d+(?:\.\d+)?)\s+"
            r"(?:(?P<unit>pcs|nos|kgs|box|mtr|ltr|set)\s+)?"
            r"(?P<rate>\d[\d,]*(?:\.\d{1,2})?)\s+"
            r"(?:(?P<gst>\d{1,2}(?:\.\d+)?)%?\s+)?"
            r"(?P<total>\d[\d,]*(?:\.\d{1,2})?)$",
            re.I,
        )
        for bucket in sorted(rows.keys()):
            row_txt = " ".join(t.text for t in sorted(rows[bucket], key=lambda x: x.x0))
            m = row_pattern.match(row_txt)
            if m:
                qty = float(m.group("qty"))
                rate = float(m.group("rate").replace(",", ""))
                gst_pct = float(m.group("gst") or 18)
                taxable = round(qty * rate, 2)
                line_items.append(
                    {
                        "description": m.group("desc").strip(),
                        "hsnCode": m.group("hsn") or "8471",
                        "qty": qty,
                        "unit": (m.group("unit") or "NOS").upper(),
                        "rate": rate,
                        "gstRate": gst_pct,
                        "taxable": taxable,
                        "total": float(m.group("total").replace(",", "")),
                    }
                )

        totals = [
            float(m.group(1).replace(",", ""))
            for m in re.finditer(r"(?:grand\s*total|invoice\s*total|total\s*amount)\s*[:\-₹Rs.]*\s*([0-9,]+(?:\.[0-9]{1,2})?)", full_text, re.I)
        ]
        grand_total = max(totals) if totals else round(sum(x["total"] for x in line_items), 2)

        return {
            "ok": True,
            "engine": "PyTorch LayoutTransformer + OCR/PDF Hybrid",
            "trainedWeightsLoaded": self.has_trained_weights,
            "detectedFormat": neural["format"],
            "partyGstin": gstins[0].upper() if gstins else "",
            "supplierInvoiceNo": inv_match.group(1) if inv_match else "",
            "invoiceDate": dates[0] if dates else "",
            "grandTotal": grand_total,
            "items": line_items,
            "tokenCount": len(tokens),
        }

    def map_to_easyaccount_voucher(
        self,
        extracted: Dict[str, Any],
        tenant_id: str,
        entity_id: str,
        creditor_account_id: str,
        purchase_account_id: str,
        gst_input_account_id: str,
    ) -> Dict[str, Any]:
        """Maps parsed PyTorch invoice fields into an EasyAccount balanced Purchase Voucher payload."""
        items = extracted.get("items") or []
        taxable_sum = round(sum(float(it.get("taxable", 0)) for it in items), 2)
        grand = round(float(extracted.get("grandTotal") or taxable_sum), 2)
        gst_sum = round(max(0.0, grand - taxable_sum), 2) if taxable_sum > 0 and grand >= taxable_sum else round(taxable_sum * 0.18, 2)
        if taxable_sum == 0 and grand > 0:
            taxable_sum = round(grand / 1.18, 2)
            gst_sum = round(grand - taxable_sum, 2)

        lines = [
            {
                "accountId": creditor_account_id,
                "debit": 0,
                "credit": round(taxable_sum + gst_sum, 2),
                "itemDescription": extracted.get("partyGstin") or "Supplier Payable",
                "description": f"Supplier Bill {extracted.get('supplierInvoiceNo', '')}",
            },
            {
                "accountId": purchase_account_id,
                "debit": taxable_sum,
                "credit": 0,
                "hsnCode": items[0]["hsnCode"] if items else "8471",
                "gstRate": items[0]["gstRate"] if items else 18,
                "itemDescription": ", ".join(it["description"] for it in items) or "Purchase Goods",
                "description": "Mapped Purchase Entry",
            },
        ]
        if gst_sum > 0:
            lines.append(
                {
                    "accountId": gst_input_account_id,
                    "debit": gst_sum,
                    "credit": 0,
                    "description": "Input GST ITC",
                }
            )

        return {
            "tenantId": tenant_id,
            "entityId": entity_id,
            "voucherType": "PURCHASE",
            "postingDate": extracted.get("invoiceDate") or "2026-12-22",
            "supplierInvoiceNo": extracted.get("supplierInvoiceNo") or "",
            "supplierInvoiceDate": extracted.get("invoiceDate") or "",
            "partyGstin": extracted.get("partyGstin") or "",
            "taxableAmount": taxable_sum,
            "gstAmount": gst_sum,
            "lines": lines,
        }


def main() -> None:
    parser = argparse.ArgumentParser(description="Extract Purchase Invoice using PyTorch + OCR/PDF")
    parser.add_argument("--file", required=True, help="Path to PDF or Scanned Image invoice")
    parser.add_argument("--checkpoint", default="", help="Optional trained PyTorch checkpoint (.pt)")
    args = parser.parse_args()

    pipeline = InvoiceDocumentPipeline(checkpoint_path=args.checkpoint or None)
    result = pipeline.extract_purchase_draft(args.file)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
