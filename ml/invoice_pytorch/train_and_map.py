"""Supervised PyTorch Training & Fine-Tuning Script for Custom Vendor Invoice Formats."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Dict, List

import torch
import torch.nn as nn
from torch.utils.data import DataLoader, Dataset

from .model import (
    BIO_TAGS,
    LAYOUT_FORMATS,
    InvoiceFormatClassifierNet,
    InvoiceLayoutTaggerNet,
    hash_token_id,
    save_checkpoint,
)


class AnnotatedInvoiceDataset(Dataset):
    """
    Expects JSONL annotations where each line is:
    {
      "tokens": ["TAX", "INVOICE", "07AKMPS7282C1ZS", ...],
      "bboxes": [[0.1, 0.05, 0.2, 0.08], ...],
      "tags": ["O", "O", "B-GSTIN", ...],
      "format": "TALLY_BOXED"
    }
    """

    def __init__(self, jsonl_path: str | Path, max_len: int = 256) -> None:
        self.samples: List[Dict] = []
        self.max_len = max_len
        self.tag_to_id = {t: i for i, t in enumerate(BIO_TAGS)}
        self.fmt_to_id = {f: i for i, f in enumerate(LAYOUT_FORMATS)}
        path = Path(jsonl_path)
        if path.exists():
            for line in path.read_text(encoding="utf-8").splitlines():
                if line.strip():
                    self.samples.append(json.loads(line))

    def __len__(self) -> int:
        return len(self.samples)

    def __getitem__(self, idx: int) -> Dict[str, torch.Tensor]:
        row = self.samples[idx]
        tokens = row["tokens"][: self.max_len]
        bboxes = row["bboxes"][: self.max_len]
        tags = row["tags"][: self.max_len]

        pad_len = self.max_len - len(tokens)
        tok_ids = [hash_token_id(t) for t in tokens] + [0] * pad_len
        spatial = [
            [b[0], b[1], b[2], b[3], max(0.0, b[2] - b[0]), max(0.0, b[3] - b[1])]
            for b in bboxes
        ] + [[0.0] * 6] * pad_len
        label_ids = [self.tag_to_id.get(t, 0) for t in tags] + [-100] * pad_len
        mask = [1] * len(tokens) + [0] * pad_len

        return {
            "token_ids": torch.tensor(tok_ids, dtype=torch.long),
            "spatial": torch.tensor(spatial, dtype=torch.float32),
            "labels": torch.tensor(label_ids, dtype=torch.long),
            "mask": torch.tensor(mask, dtype=torch.long),
        }


def train(data_jsonl: str | Path, out_ckpt: str | Path, epochs: int = 12, lr: float = 3e-4) -> None:
    device = "cuda" if torch.cuda.is_available() else "cpu"
    dataset = AnnotatedInvoiceDataset(data_jsonl)
    if len(dataset) == 0:
        raise ValueError(f"No training records found in {data_jsonl}")

    loader = DataLoader(dataset, batch_size=8, shuffle=True)
    tagger = InvoiceLayoutTaggerNet().to(device)
    format_clf = InvoiceFormatClassifierNet().to(device)
    optimizer = torch.optim.AdamW(tagger.parameters(), lr=lr, weight_decay=1e-2)
    loss_fn = nn.CrossEntropyLoss(ignore_index=-100)

    for epoch in range(1, epochs + 1):
        tagger.train()
        total_loss = 0.0
        for batch in loader:
            optimizer.zero_grad()
            logits = tagger(
                batch["token_ids"].to(device),
                batch["spatial"].to(device),
                attention_mask=batch["mask"].to(device),
            )
            loss = loss_fn(logits.view(-1, len(BIO_TAGS)), batch["labels"].to(device).view(-1))
            loss.backward()
            optimizer.step()
            total_loss += float(loss.item())
        print(f"Epoch {epoch:02d}/{epochs:02d} — Loss: {total_loss / max(1, len(loader)):.4f}")

    save_checkpoint(out_ckpt, tagger, format_clf)
    print(f"Saved PyTorch invoice model checkpoint -> {out_ckpt}")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description="Train PyTorch Invoice Layout Extractor")
    p.add_argument("--data", required=True, help="Path to annotated JSONL training file")
    p.add_argument("--out", default="ml/invoice_pytorch/weights.pt", help="Output checkpoint path")
    p.add_argument("--epochs", type=int, default=12)
    args = p.parse_args()
    train(args.data, args.out, epochs=args.epochs)
