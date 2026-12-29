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
UNIT_SET = {"PCS", "NO", "NOS", "KGS", "KG", "BOX", "BOXES", "CTN", "CARTON", "MTR", "SQF", "SQFT", "SQM", "RFT", "RMT", "FOOT_RUN", "LTR", "SET", "SETS", "ROLL", "ROLLS", "BAG", "BAGS", "PKT", "PKTS", "PACK", "UNIT", "UNT", "DOZ", "PAIR", "PAIRS", "TON", "MT", "QTL", "GMS", "CBM"}
INV_NO_RE = re.compile(r"^[A-Z]{2,6}[-/]\d{1,6}[-/]\d{2}[-/]\d{2}$|^\d{2}-\d{2}/\d{2,6}$")


def detect_format(full_text: str, is_img: bool) -> str:
    u = full_text.upper()
    if (
        "BILL OF ENTRY" in u
        or "PORT CODE" in u
        or "ASSESSABLE" in u
        or "COMMERCIAL INVOICE" in u
        or "SHIPPING BILL" in u
        or "TABLE 6A" in u
        or "EXPWOP" in u
        or "EXPWP" in u
        or "LUT ARN" in u
    ):
        return "EXPORT_CUSTOMS"
    if (
        ("QUANTITY" in u and "RATE" in u and "PER" in u)
        or "RULE 46" in u
        or "RULE 49" in u
        or "BILL OF SUPPLY" in u
        or "RCM SELF-INVOICE" in u
        or "E-INVOICE" in u
        or "IRN:" in u
    ):
        return "TALLY_BOXED"
    if "THERMAL" in u or "CASH MEMO" in u or (is_img and "TAX INVOICE" not in u):
        return "GST_THERMAL"
    if "BALANCE DUE" in u or "THANK YOU FOR YOUR BUSINESS" in u or "SEC 194" in u or "CREDIT NOTE" in u or "DEBIT NOTE" in u:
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
        tok_ids = [
            0 if (self.augment and random.random() < 0.15) else hash_token_id(t)
            for t in tokens
        ] + [0] * pad_len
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


def is_gold_sample(tokens: List[str], tags: List[str]) -> bool:
    """Rejects blank/corrupt/unreadable garbage scans so only structured Gold docs train neural weights."""
    if len(tokens) < 15:
        return False
    entity_hits = sum(1 for t in tags if t != "O")
    if entity_hits < 2:
        return False
    return True


def eval_split(tagger: nn.Module, clf: nn.Module, loader: DataLoader, loss_fn: nn.Module, device: str) -> Tuple[float, float, float, float]:
    tagger.eval()
    clf.eval()
    tot_loss, correct_tok, total_tok, correct_ent, total_ent, correct_fmt, total_docs = 0.0, 0, 0, 0, 0, 0, 0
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
            ent = valid & (lbl != 0)
            correct_ent += int((preds[ent] == lbl[ent]).sum().item())
            total_ent += int(ent.sum().item())
            correct_fmt += int((f_logits.argmax(dim=-1) == fid).sum().item())
            total_docs += int(fid.size(0))
    return (
        tot_loss / max(1, total_docs),
        100.0 * correct_tok / max(1, total_tok),
        100.0 * correct_ent / max(1, total_ent),
        100.0 * correct_fmt / max(1, total_docs),
    )


def export_portable_bundle(bundle_dir: Path, ckpt_path: Path, tagger: InvoiceLayoutTaggerNet, clf: InvoiceFormatClassifierNet, report: Dict, version: str = "3.0") -> None:
    """Exports standalone portable PyTorch + ONNX Runtime bundle (zero ERP dependencies)."""
    bundle_dir.mkdir(parents=True, exist_ok=True)
    best_pt = bundle_dir / "invoice_layout_best.pt"
    if ckpt_path.resolve() != best_pt.resolve():
        best_pt.write_bytes(ckpt_path.read_bytes())
    (bundle_dir / "config.json").write_text(
        json.dumps(
            {
                "version": version,
                "hashFn": "fnv1a_32",
                "vocabSize": 8192,
                "maxLen": 256,
                "imageSize": [128, 128],
                "bioTags": BIO_TAGS,
                "layoutFormats": LAYOUT_FORMATS,
                "metrics": report.get("bestMetrics", {}),
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    tagger_cpu = tagger.cpu().eval()
    clf_cpu = clf.cpu().eval()
    dummy_tok = torch.ones((1, 256), dtype=torch.long)
    dummy_sp = torch.zeros((1, 256, 6), dtype=torch.float32)
    dummy_msk = torch.ones((1, 256), dtype=torch.long)
    dummy_img = torch.zeros((1, 1, 128, 128), dtype=torch.float32)
    # Export ONNX with fixed batch=1? Dynamic batch works cleanly on Transformer; GRU warns on batch>1 unless using fixed batch=1.
    # Use batch_size=1 dynamic-free portable ONNX graphs so onnxruntime runs cleanly on any device without GRU warnings.
    try:
        torch.onnx.export(
            tagger_cpu,
            (dummy_tok, dummy_sp, dummy_msk),
            str(bundle_dir / "invoice_layout_tagger.onnx"),
            input_names=["token_ids", "spatial_feats", "attention_mask"],
            output_names=["tag_logits"],
            opset_version=17,
            dynamo=False,
        )
        torch.onnx.export(
            clf_cpu,
            (dummy_img,),
            str(bundle_dir / "invoice_format_clf.onnx"),
            input_names=["page_image"],
            output_names=["format_logits"],
            opset_version=17,
            dynamo=False,
        )
        print(f"Exported ONNX models to {bundle_dir}", flush=True)
    except Exception as exc:
        print(f"ONNX export skipped ({exc})", flush=True)
    model_py = Path(__file__).resolve().parent / "model.py"
    if model_py.exists():
        (bundle_dir / "model.py").write_bytes(model_py.read_bytes())


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", action="append", required=True)
    ap.add_argument("--out-ckpt", required=True)
    ap.add_argument("--out-report", required=True)
    ap.add_argument("--export-portable-dir", default="")
    ap.add_argument("--recursive", action="store_true")
    ap.add_argument("--max-docs", type=int, default=400)
    ap.add_argument("--per-dir-cap", type=int, default=0, help="Stratified cap per --dir so large folders do not dominate small/govt folders")
    ap.add_argument("--threads", type=int, default=4, help="CPU thread cap leaving cores free for live ERP/Postgres")
    ap.add_argument("--patience", type=int, default=3, help="Early stopping patience (rounds without val_loss improvement)")
    ap.add_argument("--version", default="3.0")
    ap.add_argument("--rounds", type=int, default=6)
    ap.add_argument("--epochs-per-round", type=int, default=3)
    ap.add_argument("--seed", type=int, default=20261229)
    args = ap.parse_args()

    random.seed(args.seed)
    torch.manual_seed(args.seed)
    torch.set_num_threads(max(1, args.threads))

    seen_sha = set()
    train_samples, val_samples = [], []
    skipped_garbage = 0
    dir_counts: Dict[str, int] = {}
    dir_buckets: List[Tuple[str, List[Path]]] = []
    for d in args.dir:
        dp = Path(d)
        if not dp.is_dir():
            continue
        it = dp.rglob("*") if args.recursive else dp.iterdir()
        files = [fp for fp in sorted(it) if fp.is_file() and fp.suffix.lower() in {".pdf", ".jpg", ".jpeg", ".png", ".webp"}]
        random.Random(args.seed).shuffle(files)
        if args.per_dir_cap and args.per_dir_cap > 0:
            files = files[: args.per_dir_cap]
        dir_buckets.append((dp.name, files))

    # Stratified round-robin sampling so smaller/government folders are guaranteed full representation!
    cand_pairs: List[Tuple[str, Path]] = []
    max_bucket_len = max((len(fl) for _, fl in dir_buckets), default=0)
    for idx in range(max_bucket_len):
        for dname, fl in dir_buckets:
            if idx < len(fl):
                cand_pairs.append((dname, fl[idx]))

    for dname, fp in cand_pairs:
        if len(train_samples) + len(val_samples) >= max(20, args.max_docs):
            break
        try:
            sha = hashlib.sha256(fp.read_bytes()).hexdigest()
        except Exception:
            continue
        if sha in seen_sha:
            continue
        seen_sha.add(sha)
        try:
            tokens, bboxes, thumb, full_text, is_img = extract_sample(fp)
        except Exception:
            skipped_garbage += 1
            continue
        tags = [auto_bio_tag(tok, tokens[i - 1] if i > 0 else "") for i, tok in enumerate(tokens)]
        if not is_gold_sample(tokens, tags):
            skipped_garbage += 1
            continue
        rec = {"tokens": tokens, "bboxes": bboxes, "tags": tags, "thumb": thumb, "format": detect_format(full_text, is_img), "sha": sha, "sourceDir": dname}
        dir_counts[dname] = dir_counts.get(dname, 0) + 1
        if int(sha[:4], 16) % 10 < 2:
            val_samples.append(rec)
        else:
            train_samples.append(rec)

    if not train_samples or not val_samples:
        raise RuntimeError(f"Insufficient Gold samples: train={len(train_samples)} val={len(val_samples)} skipped={skipped_garbage}")

    device = "cuda" if torch.cuda.is_available() else "cpu"
    tagger = InvoiceLayoutTaggerNet().to(device)
    clf = InvoiceFormatClassifierNet().to(device)
    params = list(tagger.parameters()) + list(clf.parameters())
    optimizer = torch.optim.AdamW(params, lr=3e-4, weight_decay=5e-2)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, args.rounds * args.epochs_per_round), eta_min=3e-5)
    # Downweight class 'O' + label smoothing so the model learns generalizable spatial/context patterns without memorizing hashes!
    cls_weights = torch.ones(len(BIO_TAGS), dtype=torch.float32, device=device)
    cls_weights[0] = 0.35
    loss_fn = nn.CrossEntropyLoss(weight=cls_weights, ignore_index=-100, label_smoothing=0.08)
    fmt_loss_fn = nn.CrossEntropyLoss(label_smoothing=0.05)

    val_loader = DataLoader(MultiModalBillDataset(val_samples, augment=False), batch_size=8, shuffle=False)
    best_val_loss = float("inf")
    best_metrics: Dict = {}
    history = []
    no_improve_rounds = 0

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
            scheduler.step()

        tr_loss, tr_tok_acc, tr_ent_acc, tr_fmt_acc = eval_split(tagger, clf, eval_train_loader, loss_fn, device)
        va_loss, va_tok_acc, va_ent_acc, va_fmt_acc = eval_split(tagger, clf, val_loader, loss_fn, device)
        gap = round(tr_ent_acc - va_ent_acc, 2)
        row = {
            "round": rnd,
            "trainLoss": round(tr_loss, 4),
            "valLoss": round(va_loss, 4),
            "trainTokAcc": round(tr_tok_acc, 2),
            "valTokAcc": round(va_tok_acc, 2),
            "trainEntityAcc": round(tr_ent_acc, 2),
            "valEntityAcc": round(va_ent_acc, 2),
            "trainFmtAcc": round(tr_fmt_acc, 2),
            "valFmtAcc": round(va_fmt_acc, 2),
            "overfitGapPct": gap,
        }
        history.append(row)
        print(f"Round {rnd}/{args.rounds} | trLoss={row['trainLoss']:.4f} vaLoss={row['valLoss']:.4f} | ent={row['trainEntityAcc']}%/{row['valEntityAcc']}% | tok={row['trainTokAcc']}%/{row['valTokAcc']}% | fmt={row['trainFmtAcc']}%/{row['valFmtAcc']}% | gap={gap}%", flush=True)
        if va_loss < best_val_loss - 1e-4:
            best_val_loss = va_loss
            best_metrics = row
            no_improve_rounds = 0
            Path(args.out_ckpt).parent.mkdir(parents=True, exist_ok=True)
            save_checkpoint(args.out_ckpt, tagger, clf)
        else:
            no_improve_rounds += 1
            if args.patience > 0 and no_improve_rounds >= args.patience:
                print(f"EARLY_STOP triggered at round {rnd} (no val_loss gain for {no_improve_rounds} rounds — anti-overfit guard)", flush=True)
                break

    report = {
        "version": args.version,
        "device": device,
        "threads": args.threads,
        "uniqueTrainDocs": len(train_samples),
        "uniqueHoldoutDocs": len(val_samples),
        "stratifiedDirCounts": dir_counts,
        "skippedGarbageOrUnreadable": skipped_garbage,
        "rounds": len(history),
        "epochsTotal": len(history) * args.epochs_per_round,
        "bestHoldoutCheckpoint": args.out_ckpt,
        "bestMetrics": best_metrics,
        "overfitAlarm": bool(best_metrics.get("overfitGapPct", 0) > 8.0),
        "history": history,
    }
    if args.export_portable_dir:
        best_data = torch.load(args.out_ckpt, map_location="cpu", weights_only=True)
        tagger_best = InvoiceLayoutTaggerNet()
        clf_best = InvoiceFormatClassifierNet()
        tagger_best.load_state_dict(best_data["tagger_state"])
        clf_best.load_state_dict(best_data["format_state"])
        export_portable_bundle(Path(args.export_portable_dir), Path(args.out_ckpt), tagger_best, clf_best, report, version=args.version)
    Path(args.out_report).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out_report).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print("=== PYTORCH TRAINING REPORT ===", flush=True)
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
