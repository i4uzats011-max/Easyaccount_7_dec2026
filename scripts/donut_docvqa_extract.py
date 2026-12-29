#!/usr/bin/env python3
"""
Optional CPU-only Donut & DocVQA document extractor for single-company / low-concurrency usage.
Uses lazy model loading, 4-thread cap (leaving 4 cores free for web ERP & PostgreSQL),
and a /proc/meminfo MemAvailable safety guard (>= 6 GiB required before loading weights).

Models:
  - cord   : naver-clova-ix/donut-base-finetuned-cord-v2  (structured receipt/invoice JSON)
  - docvqa : naver-clova-ix/donut-base-finetuned-docvqa   (document Q&A)

Usage:
  /opt/myaccount-ml-venv/bin/python scripts/donut_docvqa_extract.py \
      --image /path/to/invoice.png --mode docvqa \
      --question "What is the invoice number?"
"""

from __future__ import annotations

import argparse
import json
import os
import re
import resource
import sys
import time
from pathlib import Path

MODEL_MAP = {
    "cord": "naver-clova-ix/donut-base-finetuned-cord-v2",
    "docvqa": "naver-clova-ix/donut-base-finetuned-docvqa",
}

DEFAULT_QUESTIONS = [
    "What is the invoice number?",
    "What is the invoice date?",
    "What is the total amount?",
    "What is the GSTIN or tax ID?",
]


def get_mem_available_mb() -> float:
    meminfo = Path("/proc/meminfo")
    if not meminfo.exists():
        return 99999.0
    for line in meminfo.read_text(encoding="utf-8", errors="ignore").splitlines():
        if line.startswith("MemAvailable:"):
            kb = float(line.split()[1])
            return kb / 1024.0
    return 99999.0


def get_rss_mb() -> float:
    # Linux ru_maxrss is in KB
    return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0, 1)


def load_image(path: Path):
    from PIL import Image

    if path.suffix.lower() == ".pdf":
        import subprocess
        import tempfile

        with tempfile.TemporaryDirectory() as td:
            out_prefix = Path(td) / "page"
            subprocess.run(
                ["pdftoppm", "-png", "-r", "150", "-f", "1", "-l", "1", str(path), str(out_prefix)],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            pngs = sorted(Path(td).glob("page*.png"))
            if not pngs:
                raise RuntimeError("PDF rendering produced no PNG image")
            return Image.open(pngs[0]).convert("RGB")
    return Image.open(path).convert("RGB")


def main() -> int:
    ap = argparse.ArgumentParser(description="CPU-safe Donut / DocVQA invoice extractor")
    ap.add_argument("--image", required=True, help="Path to PNG/JPG/WEBP/PDF invoice")
    ap.add_argument("--mode", choices=["cord", "docvqa"], default="docvqa")
    ap.add_argument("--question", action="append", default=[], help="DocVQA question (repeatable)")
    ap.add_argument("--max-tokens", type=int, default=256)
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--min-free-mb", type=float, default=6144.0)
    ap.add_argument("--quantize", action="store_true", help="Apply dynamic int8 quantization on linear layers for lower RAM")
    args = ap.parse_args()

    img_path = Path(args.image)
    if not img_path.exists():
        print(json.dumps({"ok": False, "error": f"Image not found: {img_path}"}))
        return 2

    free_mb = get_mem_available_mb()
    if free_mb < args.min_free_mb:
        print(json.dumps({
            "ok": False,
            "error": f"MemAvailable {free_mb:.0f} MB is below safety guard {args.min_free_mb:.0f} MB",
        }))
        return 3

    try:
        import torch
        from transformers import DonutProcessor, VisionEncoderDecoderModel
    except ImportError as exc:
        print(json.dumps({
            "ok": False,
            "error": f"Missing dependency: {exc}. Install transformers, timm, sentencepiece, safetensors in /opt/myaccount-ml-venv.",
        }))
        return 4

    torch.set_num_threads(max(1, min(args.threads, os.cpu_count() or 4)))
    ft_dir = Path("/var/www/myaccount-erp-v2/storage/ml_weights") / (
        "donut_docvqa_finetuned" if args.mode == "docvqa" else "donut_cord_finetuned"
    )
    model_id = str(ft_dir) if (ft_dir / "config.json").exists() else MODEL_MAP[args.mode]

    t0 = time.perf_counter()
    processor = DonutProcessor.from_pretrained(model_id)
    model = VisionEncoderDecoderModel.from_pretrained(model_id)
    model.eval()
    if args.quantize:
        model = torch.quantization.quantize_dynamic(model, {torch.nn.Linear}, dtype=torch.qint8)
    load_s = round(time.perf_counter() - t0, 2)

    image = load_image(img_path)
    pixel_values = processor(image, return_tensors="pt").pixel_values

    t1 = time.perf_counter()
    if args.mode == "cord":
        task_prompt = "<s_cord-v2>"
        decoder_input_ids = processor.tokenizer(task_prompt, add_special_tokens=False, return_tensors="pt").input_ids
        with torch.inference_mode():
            outputs = model.generate(
                pixel_values,
                decoder_input_ids=decoder_input_ids,
                max_length=min(model.decoder.config.max_position_embeddings, args.max_tokens),
                pad_token_id=processor.tokenizer.pad_token_id,
                eos_token_id=processor.tokenizer.eos_token_id,
                use_cache=True,
                bad_words_ids=[[processor.tokenizer.unk_token_id]],
                return_dict_in_generate=True,
            )
        seq = processor.batch_decode(outputs.sequences)[0]
        seq = seq.replace(processor.tokenizer.eos_token, "").replace(processor.tokenizer.pad_token, "")
        seq = re.sub(r"<.*?>", "", seq, count=1).strip()
        parsed = processor.token2json(seq)
        result = {"parsed": parsed}
    else:
        questions = args.question if args.question else DEFAULT_QUESTIONS
        answers = {}
        with torch.inference_mode():
            # Cache Swin vision encoder output once across all DocVQA questions (~3-4x faster on CPU)
            encoder_outputs = model.get_encoder()(pixel_values, return_dict=True)
            for q in questions:
                prompt = f"<s_docvqa><s_question>{q}</s_question><s_answer>"
                decoder_input_ids = processor.tokenizer(prompt, add_special_tokens=False, return_tensors="pt").input_ids
                outputs = model.generate(
                    encoder_outputs=encoder_outputs,
                    decoder_input_ids=decoder_input_ids,
                    max_length=min(model.decoder.config.max_position_embeddings, args.max_tokens),
                    pad_token_id=processor.tokenizer.pad_token_id,
                    eos_token_id=processor.tokenizer.eos_token_id,
                    use_cache=True,
                    bad_words_ids=[[processor.tokenizer.unk_token_id]],
                    return_dict_in_generate=True,
                )
                seq = processor.batch_decode(outputs.sequences)[0]
                seq = seq.replace(processor.tokenizer.eos_token, "").replace(processor.tokenizer.pad_token, "")
                seq = re.sub(r"<.*?>", "", seq, count=1).strip()
                answers[q] = processor.token2json(seq)
        result = {"answers": answers}

    infer_s = round(time.perf_counter() - t1, 2)
    print(json.dumps({
        "ok": True,
        "mode": args.mode,
        "model": model_id,
        "quantized": bool(args.quantize),
        "threads": torch.get_num_threads(),
        "mem_available_before_mb": round(free_mb, 1),
        "peak_rss_mb": get_rss_mb(),
        "elapsed_load_s": load_s,
        "elapsed_infer_s": infer_s,
        "result": result,
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
