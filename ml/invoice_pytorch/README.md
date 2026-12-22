# PyTorch Multi-Format Purchase Invoice Extractor & Mapper

Neural layout classification (`InvoiceFormatClassifierNet`) and spatial token BIO sequence tagging (`InvoiceLayoutTaggerNet`) to read scanned copies (`.png`, `.jpg`, `.webp`) and multi-format PDFs, extract vendor GSTIN, bill number/date, HSN, quantity, unit, rate, GST %, and line totals, and map them straight into EasyAccount Purchase Vouchers (`/api/accounting/vouchers`).

## Usage

```bash
pip install -r ml/invoice_pytorch/requirements.txt

# Extract a PDF or scanned bill JSON draft
python -m ml.invoice_pytorch.extractor --file path/to/supplier_bill.pdf

# Train on your custom vendor invoice annotations (JSONL)
python -m ml.invoice_pytorch.train_and_map --data data/annotated_bills.jsonl --epochs 20
```
