#!/usr/bin/env python3
"""
Standalone Portable Invoice Layout & Field Tagger Inference CLI.
Runs ANYWHERE with zero ERP imports — supports ONNX Runtime (preferred, tiny & fast)
or PyTorch (.pt fallback).

Usage:
  python predict_standalone.py --bundle ./portable_bundle --file /path/to/invoice.pdf
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import List, Tuple

import cv2
import numpy as np


def hash_token_id(token: str, vocab_size: int = 8192) -> int:
    clean = token.strip().lower()
    if not clean:
        return 0
    h = 2166136261
    for ch in clean:
        h ^= ord(ch)
        h = (h * 16777619) & 0xFFFFFFFF
    return (h % (vocab_size - 1)) + 1


def extract_page(fp: Path) -> Tuple[List[str], List[List[float]], np.ndarray]:
    if fp.suffix.lower() == ".pdf":
        import fitz

        doc = fitz.open(str(fp))
        page = doc[0]
        w, h = max(1.0, page.rect.width), max(1.0, page.rect.height)
        tokens, bboxes = [], []
        for wd in page.get_text("words")[:256]:
            t = str(wd[4]).strip()
            if not t:
                continue
            tokens.append(t)
            bboxes.append([wd[0] / w, wd[1] / h, wd[2] / w, wd[3] / h])
        pix = page.get_pixmap(matrix=fitz.Matrix(0.5, 0.5), colorspace=fitz.csGRAY)
        arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
        return tokens, bboxes, cv2.resize(arr, (128, 128), interpolation=cv2.INTER_AREA)

    import pytesseract

    img = cv2.imread(str(fp))
    if img is None:
        return [], [], np.zeros((128, 128), dtype=np.uint8)
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    thumb = cv2.resize(gray, (128, 128), interpolation=cv2.INTER_AREA)
    h, w = gray.shape[:2]
    data = pytesseract.image_to_data(gray, lang="eng", config="--oem 1 --psm 6", output_type=pytesseract.Output.DICT)
    tokens, bboxes = [], []
    for i, raw in enumerate(data.get("text", [])):
        t = str(raw).strip()
        try:
            conf = float(data["conf"][i])
        except Exception:
            conf = -1.0
        if not t or conf < 20:
            continue
        x0, y0 = data["left"][i] / max(1.0, w), data["top"][i] / max(1.0, h)
        x1 = min(1.0, (data["left"][i] + data["width"][i]) / max(1.0, w))
        y1 = min(1.0, (data["top"][i] + data["height"][i]) / max(1.0, h))
        tokens.append(t)
        bboxes.append([x0, y0, x1, y1])
        if len(tokens) >= 256:
            break
    return tokens, bboxes, thumb


def predict(bundle_dir: Path, file_path: Path) -> dict:
    cfg = json.loads((bundle_dir / "config.json").read_text(encoding="utf-8"))
    max_len = int(cfg.get("maxLen", 256))
    vocab_size = int(cfg.get("vocabSize", 8192))
    bio_tags = cfg["bioTags"]
    formats = cfg["layoutFormats"]

    tokens, bboxes, thumb = extract_page(file_path)
    if not tokens:
        return {"file": str(file_path), "quality": "GARBAGE_UNREADABLE", "format": None, "entities": {}}

    pad = max_len - len(tokens)
    tok_ids = np.array([[hash_token_id(t, vocab_size) for t in tokens] + [0] * pad], dtype=np.int64)
    sp = np.array(
        [
            [[b[0], b[1], b[2], b[3], max(0.0, b[2] - b[0]), max(0.0, b[3] - b[1])] for b in bboxes]
            + [[0.0] * 6] * pad
        ],
        dtype=np.float32,
    )
    msk = np.array([[1] * len(tokens) + [0] * pad], dtype=np.int64)
    img = (thumb.astype(np.float32) / 255.0)[None, None, :, :]

    tagger_onnx = bundle_dir / "invoice_layout_tagger.onnx"
    clf_onnx = bundle_dir / "invoice_format_clf.onnx"
    if tagger_onnx.exists() and clf_onnx.exists():
        import onnxruntime as ort

        t_sess = ort.InferenceSession(str(tagger_onnx), providers=["CPUExecutionProvider"])
        c_sess = ort.InferenceSession(str(clf_onnx), providers=["CPUExecutionProvider"])
        tag_logits = t_sess.run(None, {"token_ids": tok_ids, "spatial_feats": sp, "attention_mask": msk})[0][0]
        fmt_logits = c_sess.run(None, {"page_image": img})[0][0]
        backend = "onnxruntime"
    else:
        import sys
        import torch

        sys.path.insert(0, str(bundle_dir))
        from model import load_checkpoint

        b = load_checkpoint(bundle_dir / "invoice_layout_best.pt", device="cpu")
        with torch.no_grad():
            tag_logits = b.tagger(torch.from_numpy(tok_ids), torch.from_numpy(sp), torch.from_numpy(msk)).numpy()[0]
            fmt_logits = b.format_clf(torch.from_numpy(img)).numpy()[0]
        backend = "pytorch"

    pred_ids = np.argmax(tag_logits[: len(tokens)], axis=-1)
    fmt_name = formats[int(np.argmax(fmt_logits))]
    entities = {}
    for tok, pid in zip(tokens, pred_ids):
        tag = bio_tags[int(pid)]
        if tag != "O":
            entities.setdefault(tag, []).append(tok)

    return {
        "file": str(file_path),
        "backend": backend,
        "quality": "GOLD" if len(entities) >= 2 else "NEEDS_REVIEW",
        "format": fmt_name,
        "tokenCount": len(tokens),
        "entities": entities,
    }


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--bundle", required=True)
    ap.add_argument("--file", required=True)
    args = ap.parse_args()
    print(json.dumps(predict(Path(args.bundle), Path(args.file)), indent=2, ensure_ascii=False))
