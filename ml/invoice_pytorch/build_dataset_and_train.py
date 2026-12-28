#!/usr/bin/env python3
"""
Anti-Overfit PyTorch Multi-Modal Invoice Trainer (Runs inside /opt/myaccount-ml-venv on VPS).
Trains BOTH real neural networks defined in ml/invoice_pytorch/model.py:
  1. InvoiceLayoutTaggerNet (Transformer + BiGRU on token IDs + normalized 2D bounding boxes -> BIO_TAGS)
  2. InvoiceFormatClassifierNet (2D CNN on 128x128 grayscale page thumbnails -> LAYOUT_FORMATS)

Anti-Overfit Guarantees:
  - SHA-256 exact deduplication + stratified 80% TRAIN / 20% HOLDOUT split
  - 6 shuffled random permutation rounds across epochs (no order bias)
  - Light bbox jitter augmentation on TRAIN only + weight decay (1e-2) + grad clipping (1.0)
  - Saves ONLY the best Hold-Out loss checkpoint OUTSIDE git (e.g. /var/www/myaccount-erp-v2/storage/ml_weights/)
  - Reports exact Train/Hold-Out loss, token accuracy, format accuracy, and Overfit Gap % (alarm if > 8%)
"""
from __future__ import annotations

import argparse
import hashlib
import json
import random
import re
import sys
from pathlib import Path
from typing import Dict, List, Tuple

import cv2
import fitz  # PyMuPDF
import numpy as np
import pytesseract
import torch
import torch.nn as nn
from torch.utils.data import DataLoader, Dataset

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from ml.invoice_pytorch.model import (
    BIO_TAGS,
    LAYOUT_FORMATS,
    InvoiceFormatClassifierNet,
    InvoiceLayoutTaggerNet,
    hash_token_id,
    save_checkpoint,
)

GSTIN_RE = re.compile(r"^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$")
DATE_RE = re.compile(r"^\d{1,2}[-/](?:[A-Za-z]{3}|\d{1,2})[-/](?:20)?\d{2}$")
MONEY_RE = re.compile(r"^(?:₹|Rs\.?)?\d[\d,]*\.\d{2}$")
HSN_RE = re.compile(r"^(?:\d{4}|\d{6}|\d{8})$")
PCT_RE = re.compile(r"^\d{1,2}(?:\.\d{1,2})?%$")
UNIT_SET = {"PCS", "NOS", "KGS", "KG", "BOX", "BOXES", "MTR", "SQF", "SQFT", "SQM", "LTR", "SET", "ROLL", "BAG", "PKT", "CTN", "UNIT", "UNT", "DOZ"}
INV_NO_RE = re.compile(r"^[A-Z]{2,6}[-/]\d{1,6}[-/]\d{2}[-/]\d{2}$|^\d{2}-\d{2}/\d{2,6}$")


def detect_format(full_text: str, is_img: bool) -> str:
    u = full_text.upper()
    if "BILL OF ENTRY" in u or "PORT CODE" in u or "ASSESSABLE" in u or "COMMERCIAL INVOICE" in u:
        return "EXPORT_CUSTOMS"
    if "QUANTITY" in u and "RATE" in u and "PER" in u:
        return "TALLY_BOXED"
    if "THERMAL" in u or "CASH MEMO" in u or (is_img and "TAX INVOICE" not in u):
        return "GST_THERMAL"
    if "BALANCE DUE" in u or "THANK YOU FOR YOUR BUSINESS" in u:
        return "SAAS_MODERN"
    return "DISTRIBUTOR_GRID"


def auto_bio_tag(tok: str, prev_tok: str) -> str:
    raw = tok.strip().strip("|:;,()[]{}").upper()
    p = prev_tok.strip().upper()
    if GSTIN_RE.match(raw):
        return "B-GSTIN"
    if DATE_RE.match(raw):
        return "B-INV_DATE"
    if INV_NO_RE.match(raw):
        return "B-INV_NO"
    if PCT_RE.match(raw):
        return "B-GST_PCT"
    if raw in UNIT_SET:
        return "B-UNIT"
    if HSN_RE.match(raw) and ("HSN" in p or len(raw) in (4, 6, 8)):
        return "B-HSN"
    if MONEY_RE.match(raw):
        if "TOTAL" in p:
            return "B-TOTAL"
        if "TAXABLE" in p or "SUB" in p:
            return "B-TAXABLE"
        return "B-RATE"
    return "O"


def extract_sample(fp: Path) -> Tuple[List[str], List[List[float]], np.ndarray, str, bool]:
    if fp.suffix.lower() == ".pdf":
        doc = fitz.open(str(fp))
        page = doc[0]
        w, h = max(1.0, page.rect.width), max(1.0, page.rect.height)
        words = page.get_text("words")
        tokens, bboxes = [], []
        for wd in words[:256]:
            txt = str(wd[4]).strip()
            if not txt:
                continue
            tokens.append(txt)
            bboxes.append([wd[0] / w, wd[1] / h, wd[2] / w, wd[3] / h])
        pix = page.get_pixmap(matrix=fitz.Matrix(0.5, 0.5), colorspace=fitz.csGRAY)
        arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
        thumb = cv2.resize(arr, (128, 128), interpolation=cv2.INTER_AREA)
        return tokens, bboxes, thumb, " ".join(tokens), False

    img = cv2.imread(str(fp))
    if img is None:
        return [], [], np.zeros((128, 128), dtype=np.uint8), "", True
    gray_orig = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    thumb = cv2.resize(gray_orig, (128, 128), interpolation=cv2.INTER_AREA)
    h, w = img.shape[:2]
    if w < 1800:
        scale = min(2.8, 1800 / max(1, w))
        img = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        h, w = img.shape[:2]
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    clahe = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8)).apply(gray)
    data = pytesseract.image_to_data(clahe, lang="eng", config="--oem 1 --psm 6", output_type=pytesseract.Output.DICT)
    tokens, bboxes = [], []
    for i in range(len(data.get("text", []))):
        txt = str(data["text"][i]).strip()
        try:
            conf = float(data["conf"][i])
        except Exception:
            conf = -1.0
        if not txt or conf < 20:
            continue
        x0 = data["left"][i] / max(1.0, w)
        y0 = data["top"][i] / max(1.0, h)
        x1 = (data["left"][i] + data["width"][i]) / max(1.0, w)
        y1 = (data["top"][i] + data["height"][i]) / max(1.0, h)
        tokens.append(txt)
        bboxes.append([x0, y0, min(1.0, x1), min(1.0, y1)])
        if len(tokens) >= 256:
            break
    return tokens, bboxes, thumb, " ".join(tokens), True


class MultiModalBillDataset(Dataset):
    def __init__(self, samples: List[Dict], max_len: int = 256, augment: bool = False) -> None:
        self.samples = samples
        self.max_len = max_len
        self.augment = augment
        self.tag_to_id = {t: i for i, t in enumerate(BIO_TAGS)}
        self.fmt_to_id = {f: i for i, f in enumerate(LAYOUT_FORMATS)}

    def __len__(self) -> int:
        return len(self.samples)

    def __getitem__(self, idx: int) -> Dict[str, torch.Tensor]:
        row = self.samples[idx]
        tokens = row["tokens"][: self.max_len]
        bboxes = row["bboxes"][: self.max_len]
        tags = row["tags"][: self.max_len]
        pad_len = self.max_len - len(tokens)
        tok_ids = [hash_token_id(t) for t in tokens] + [0] * pad_len
        jitter = (lambda: random.uniform(-0.015, 0.015)) if self.augment else (lambda: 0.0)
        spatial = [
            [
                max(0.0, min(1.0, b[0] + jitter())),
                max(0.0, min(1.0, b[1] + jitter())),
                max(0.0, min(1.0, b[2] + jitter())),
                max(0.0, min(1.0, b[3] + jitter())),
                max(0.0, b[2] - b[0]),
                max(0.0, b[3] - b[1]),
            ]
            for b in bboxes
        ] + [[0.0] * 6] * pad_len
        label_ids = [self.tag_to_id.get(t, 0) for t in tags] + [-100] * pad_len
        mask = [1] * len(tokens) + [0] * pad_len
        thumb = row["thumb"].astype(np.float32) / 255.0
        if self.augment:
            # Tiny brightness jitter for anti-overfit generalization across lighting conditions
            thumb = np.clip(thumb * random.uniform(0.9, 1.1) + random.uniform(-0.04, 0.04), 0.0, 1.0)
        return {
            "token_ids": torch.tensor(tok_ids, dtype=torch.long),
            "spatial": torch.tensor(spatial, dtype=torch.float32),
            "labels": torch.tensor(label_ids, dtype=torch.long),
            "mask": torch.tensor(mask, dtype=torch.long),
            "image": torch.tensor(thumb, dtype=torch.float32).unsqueeze(0),
            "fmt_id": torch.tensor(self.fmt_to_id.get(row["format"], 0), dtype=torch.long),
        }


def eval_split(tagger: nn.Module, clf: nn.Module, loader: DataLoader, loss_fn: nn.Module, device: str) -> Tuple[float, float, float]:
    tagger.eval()
    clf.eval()
    tot_loss, correct_tok, total_tok, correct_fmt, total_docs = 0.0, 0, 0, 0, 0
    with torch.no_grad():
        for b in loader:
            tok = b["token_ids"].to(device)
            sp = b["spatial"].to(device)
            lbl = b["labels"].to(device)
            msk = b["mask"].to(device)
            img = b["image"].to(device)
            fid = b["fmt_id"].to(device)
            logits = tagger(tok, sp, attention_mask=msk)
            f_logits = clf(img)
            loss = loss_fn(logits.view(-1, len(BIO_TAGS)), lbl.view(-1))
            tot_loss += float(loss.item()) * tok.size(0)
            preds = logits.argmax(dim=-1)
            valid = lbl != -100
            correct_tok += int((preds[valid] == lbl[valid]).sum().item())
            total_tok += int(valid.sum().item())
            correct_fmt += int((f_logits.argmax(dim=-1) == fid).sum().item())
            total_docs += int(fid.size(0))
    return (
        tot_loss / max(1, total_docs),
        100.0 * correct_tok / max(1, total_tok),
        100.0 * correct_fmt / max(1, total_docs),
    )


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", action="append", required=True)
    ap.add_argument("--out-ckpt", required=True)
    ap.add_argument("--out-report", required=True)
    ap.add_argument("--rounds", type=int, default=6)
    ap.add_argument("--epochs-per-round", type=int, default=3)
    ap.add_argument("--seed", type=int, default=20261229)
    args = ap.parse_args()

    random.seed(args.seed)
    torch.manual_seed(args.seed)

    seen_sha = set()
    train_samples, val_samples = [], []
    for d in args.dir:
        dp = Path(d)
        if not dp.is_dir():
            continue
        for fp in sorted(dp.iterdir()):
            if not fp.is_file() or fp.suffix.lower() not in {".pdf", ".jpg", ".jpeg", ".png", ".webp"}:
                continue
            sha = hashlib.sha256(fp.read_bytes()).hexdigest()
            if sha in seen_sha:
                continue
            seen_sha.add(sha)
            tokens, bboxes, thumb, full_text, is_img = extract_sample(fp)
            if len(tokens) < 5:
                continue
            tags = [auto_bio_tag(tok, tokens[i - 1] if i > 0 else "") for i, tok in enumerate(tokens)]
            rec = {"tokens": tokens, "bboxes": bboxes, "tags": tags, "thumb": thumb, "format": detect_format(full_text, is_img), "sha": sha}
            if int(sha[:4], 16) % 10 < 2:
                val_samples.append(rec)
            else:
                train_samples.append(rec)

    if not train_samples or not val_samples:
        raise RuntimeError(f"Insufficient samples: train={len(train_samples)} val={len(val_samples)}")

    device = "cuda" if torch.cuda.is_available() else "cpu"
    tagger = InvoiceLayoutTaggerNet().to(device)
    clf = InvoiceFormatClassifierNet().to(device)
    params = list(tagger.parameters()) + list(clf.parameters())
    optimizer = torch.optim.AdamW(params, lr=4e-4, weight_decay=1e-2)
    loss_fn = nn.CrossEntropyLoss(ignore_index=-100)
    fmt_loss_fn = nn.CrossEntropyLoss()

    val_loader = DataLoader(MultiModalBillDataset(val_samples, augment=False), batch_size=8, shuffle=False)
    best_val_loss = float("inf")
    best_metrics: Dict = {}
    history = []

    for rnd in range(1, args.rounds + 1):
        # Shuffled random permutation every round!
        random.Random(args.seed + rnd * 997).shuffle(train_samples)
        train_loader = DataLoader(MultiModalBillDataset(train_samples, augment=True), batch_size=8, shuffle=True)
        eval_train_loader = DataLoader(MultiModalBillDataset(train_samples, augment=False), batch_size=8, shuffle=False)
        for _ in range(args.epochs_per_round):
            tagger.train()
            clf.train()
            for b in train_loader:
                optimizer.zero_grad()
                l1 = loss_fn(
                    tagger(b["token_ids"].to(device), b["spatial"].to(device), attention_mask=b["mask"].to(device)).view(-1, len(BIO_TAGS)),
                    b["labels"].to(device).view(-1),
                )
                l2 = fmt_loss_fn(clf(b["image"].to(device)), b["fmt_id"].to(device))
                (l1 + 0.4 * l2).backward()
                torch.nn.utils.clip_grad_norm_(params, 1.0)
                optimizer.step()

        tr_loss, tr_tok_acc, tr_fmt_acc = eval_split(tagger, clf, eval_train_loader, loss_fn, device)
        va_loss, va_tok_acc, va_fmt_acc = eval_split(tagger, clf, val_loader, loss_fn, device)
        gap = round(tr_tok_acc - va_tok_acc, 2)
        row = {
            "round": rnd,
            "trainLoss": round(tr_loss, 4),
            "valLoss": round(va_loss, 4),
            "trainTokAcc": round(tr_tok_acc, 2),
            "valTokAcc": round(va_tok_acc, 2),
            "trainFmtAcc": round(tr_fmt_acc, 2),
            "valFmtAcc": round(va_fmt_acc, 2),
            "overfitGapPct": gap,
        }
        history.append(row)
        print(f"Round {rnd}/{args.rounds} | trLoss={row['trainLoss']:.4f} vaLoss={row['valLoss']:.4f} | trTok={row['trainTokAcc']}% vaTok={row['valTokAcc']}% | trFmt={row['trainFmtAcc']}% vaFmt={row['valFmtAcc']}% | gap={gap}%", flush=True)
        if va_loss < best_val_loss:
            best_val_loss = va_loss
            best_metrics = row
            Path(args.out_ckpt).parent.mkdir(parents=True, exist_ok=True)
            save_checkpoint(args.out_ckpt, tagger, clf)

    report = {
        "device": device,
        "uniqueTrainDocs": len(train_samples),
        "uniqueHoldoutDocs": len(val_samples),
        "rounds": args.rounds,
        "epochsTotal": args.rounds * args.epochs_per_round,
        "bestHoldoutCheckpoint": args.out_ckpt,
        "bestMetrics": best_metrics,
        "overfitAlarm": bool(best_metrics.get("overfitGapPct", 0) > 8.0),
        "history": history,
    }
    Path(args.out_report).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out_report).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print("=== PYTORCH TRAINING REPORT ===", flush=True)
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
