#!/usr/bin/env python3
"""
Adaptive OpenCV + Tesseract Preprocessing Pipeline for WhatsApp/Scanned Accounting Bills.
Runs inside /opt/myaccount-ml-venv on the VPS.
Handles low-res phone photos, uneven shadows, rotation/skew, thermal receipts, and Tally/BUSY grid lines.
Key anti-truncation design:
  - Suppresses thin horizontal/vertical table borders so Tesseract reads clean numbers instead of '|'/'[' noise.
  - Scores variants by *invoice information yield* (money/decimal tokens, valid-shaped GSTINs, HSN/Qty/Tax/Total keywords,
    and table row density), NOT raw mean confidence alone (because psm=4 often drops right-hand amount columns and
    reports artificially high confidence on only the clean header!).
Prints clean JSON {"text": ..., "psm": ..., "mean_conf": ..., "method": ..., "money_tokens": ...} to stdout.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import cv2
import numpy as np
import pytesseract

MONEY_RE = re.compile(r"(?:\d{1,3}(?:,\d{2,3})+|\d+)\.\d{2}\b")
GSTIN_LIKE_RE = re.compile(r"\b\d{2}[A-Z0-9]{10}\d[A-Z0-9]Z[A-Z0-9]\b")
INVOICE_KW_RE = re.compile(
    r"\b(?:tax\s+invoice|invoice\s*no|bill\s*no|credit\s*note|debit\s*note|gstin|hsn|sac|cgst|sgst|igst|taxable|grand\s*total|total|amount|qty|quantity|rate|buyer|consignee|bill\s*to)\b",
    re.IGNORECASE,
)


def deskew_gray(gray: np.ndarray) -> np.ndarray:
    edges = cv2.Canny(gray, 50, 150, apertureSize=3)
    lines = cv2.HoughLinesP(edges, 1, np.pi / 180, threshold=120, minLineLength=80, maxLineGap=10)
    if lines is None:
        return gray
    angles = []
    for ln in lines[:140]:
        vals = np.asarray(ln).reshape(-1)
        if vals.size < 4:
            continue
        x1, y1, x2, y2 = int(vals[0]), int(vals[1]), int(vals[2]), int(vals[3])
        ang = float(np.degrees(np.arctan2(y2 - y1, x2 - x1)))
        if -15.0 <= ang <= 15.0:
            angles.append(ang)
    if not angles:
        return gray
    median_angle = float(np.median(angles))
    if abs(median_angle) < 0.35:
        return gray
    h, w = gray.shape[:2]
    center = (w // 2, h // 2)
    mat = cv2.getRotationMatrix2D(center, median_angle, 1.0)
    return cv2.warpAffine(gray, mat, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)


def remove_table_lines(bin_img: np.ndarray) -> np.ndarray:
    """
    Removes long horizontal and vertical grid lines from a white-background binary image
    so Tesseract does not corrupt cell digits/text adjacent to table borders.
    """
    inv = 255 - bin_img
    h, w = inv.shape[:2]
    horiz_k = cv2.getStructuringElement(cv2.MORPH_RECT, (max(30, w // 18), 1))
    vert_k = cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(30, h // 24)))
    horiz = cv2.morphologyEx(inv, cv2.MORPH_OPEN, horiz_k, iterations=1)
    vert = cv2.morphologyEx(inv, cv2.MORPH_OPEN, vert_k, iterations=1)
    grid = cv2.add(horiz, vert)
    # Slightly dilate grid mask only by 1px to remove anti-aliased border halo without clipping digits
    grid = cv2.dilate(grid, np.ones((2, 2), np.uint8), iterations=1)
    cleaned_inv = cv2.subtract(inv, grid)
    # Mild opening? No — keep thin punctuation like '.' and '/' intact!
    return 255 - cleaned_inv


def auto_crop_document_page(img_bgr: np.ndarray) -> np.ndarray:
    """
    Safely detects and crops a white paper invoice lying on a dark table/floor/jeans background.
    Skips cropping automatically for clean screenshots/scans where the page already fills the frame
    or when no clear high-confidence bright page region exists (never clips bill edges!).
    """
    h, w = img_bgr.shape[:2]
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    # Only consider cropping if corners look darker/busier than the center (typical phone photo)
    border_mean = float(np.mean(np.concatenate([gray[:25, :].ravel(), gray[-25:, :].ravel(), gray[:, :25].ravel(), gray[:, -25:].ravel()])))
    center_mean = float(np.mean(gray[h // 4 : (3 * h) // 4, w // 4 : (3 * w) // 4]))
    if border_mean > 215 or center_mean - border_mean < 18:
        return img_bgr

    blur = cv2.GaussianBlur(gray, (9, 9), 0)
    _, thresh = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    # Close thin ink lines inside the white sheet so the whole invoice forms one solid blob
    k = cv2.getStructuringElement(cv2.MORPH_RECT, (max(15, w // 40), max(15, h // 40)))
    solid = cv2.morphologyEx(thresh, cv2.MORPH_CLOSE, k, iterations=2)
    contours, _ = cv2.findContours(solid, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return img_bgr
    biggest = max(contours, key=cv2.contourArea)
    area_ratio = cv2.contourArea(biggest) / float(max(1, h * w))
    if not (0.30 <= area_ratio <= 0.94):
        return img_bgr
    x, y, bw, bh = cv2.boundingRect(biggest)
    # Tight clean padding matching winning v5 permutation run (31/8/0, 100% train & holdout)
    pad_x = max(12, int(bw * 0.025))
    pad_y = max(12, int(bh * 0.025))
    x0 = max(0, x - pad_x)
    y0 = max(0, y - pad_y)
    x1 = min(w, x + bw + pad_x)
    y1 = min(h, y + bh + pad_y)
    return img_bgr[y0:y1, x0:x1]


def detect_paper_tint(img_bgr: np.ndarray) -> str:
    """
    Detects tinted carbon-copy billbook paper (e.g. pink/red, yellow/buff, light blue/green)
    by inspecting the median HSV and RGB channel bias of bright background pixels.
    """
    h, w = img_bgr.shape[:2]
    crop = img_bgr[h // 6 : (5 * h) // 6, w // 6 : (5 * w) // 6]
    if crop.size == 0:
        return "white"
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    # Focus on paper background (brighter half of pixels)
    v_med = np.median(hsv[:, :, 2])
    bg_mask = hsv[:, :, 2] >= max(60, v_med * 0.85)
    if int(np.sum(bg_mask)) < 200:
        return "white"
    sat_med = float(np.median(hsv[:, :, 1][bg_mask]))
    if sat_med < 26.0:
        return "white"
    b_med = float(np.median(crop[:, :, 0][bg_mask]))
    g_med = float(np.median(crop[:, :, 1][bg_mask]))
    r_med = float(np.median(crop[:, :, 2][bg_mask]))
    if r_med - g_med >= 18.0 and r_med >= b_med:
        return "pink_red"
    if r_med - b_med >= 22.0 and g_med - b_med >= 14.0:
        return "yellow_buff"
    if b_med - r_med >= 18.0:
        return "blue_tinted"
    return "tinted_other"


def _normalize_ink_channel(chan: np.ndarray) -> np.ndarray:
    """Illumination-flattens and CLAHE-enhances a single-channel ink image (dark ink on bright paper)."""
    bg = cv2.medianBlur(chan, 35)
    norm = cv2.divide(chan, np.maximum(bg, 1), scale=255)
    clahe = cv2.createCLAHE(clipLimit=2.6, tileGridSize=(8, 8))
    return clahe.apply(norm)


def preprocess_variants(img_bgr: np.ndarray) -> tuple[str, list[tuple[str, np.ndarray]]]:
    img_bgr = auto_crop_document_page(img_bgr)
    h, w = img_bgr.shape[:2]
    # Upscale phone photos so small 7-8pt HSN/GSTIN/rate digits hit ~300 DPI equivalent
    target_min_w = 2200
    if w < target_min_w:
        scale = min(3.2, target_min_w / max(1, w))
        img_bgr = cv2.resize(img_bgr, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)

    paper_tint = detect_paper_tint(img_bgr)
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    gray = deskew_gray(gray)

    variants: list[tuple[str, np.ndarray]] = []
    # NOTE: Benchmarked on real cursive pink-carbon billbooks:
    # (R-B) / Lab-b* Tesseract passes scored conf=26-29 vs 44-45 for clahe_denoise and added +20s/image.
    # Therefore keep paper_tint metadata for Vision AI / HTR routing, without wasting CPU on slower Tesseract loops.

    # Variant A: CLAHE contrast + gentle bilateral denoise (keeps anti-aliasing for LSTM Tesseract)
    clahe = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8))
    enhanced = clahe.apply(gray)
    den = cv2.bilateralFilter(enhanced, 5, 35, 35)

    # Variant B: Illumination normalization + Otsu + table-border removal
    bg = cv2.medianBlur(gray, 35)
    norm = cv2.divide(gray, np.maximum(bg, 1), scale=255)
    _, otsu = cv2.threshold(norm, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    otsu_nogrid = remove_table_lines(otsu)

    # Variant C: Adaptive Gaussian threshold + table-border removal (shadowed phone photos)
    adapt = cv2.adaptiveThreshold(
        cv2.GaussianBlur(gray, (3, 3), 0),
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY,
        35,
        11,
    )
    adapt_nogrid = remove_table_lines(adapt)

    # Variant D: Unsharp-masked grayscale (best for slightly blurry WhatsApp JPEG compression)
    blur = cv2.GaussianBlur(enhanced, (0, 0), 1.4)
    sharp = cv2.addWeighted(enhanced, 1.5, blur, -0.5, 0)

    variants.extend([
        ("clahe_denoise", den),
        ("otsu_nogrid", otsu_nogrid),
        ("adapt_nogrid", adapt_nogrid),
        ("unsharp_gray", sharp),
    ])
    return paper_tint, variants


def score_ocr(img: np.ndarray, psm: int = 6, lang: str = "eng") -> tuple[str, float, float, int]:
    cfg = f"--oem 1 --psm {psm} -c preserve_interword_spaces=1"
    data = pytesseract.image_to_data(img, lang=lang, config=cfg, output_type=pytesseract.Output.DICT)
    confs = []
    words = []
    for w, c in zip(data.get("text", []), data.get("conf", [])):
        try:
            cv = float(c)
            if cv >= 0 and str(w).strip():
                confs.append(cv)
                words.append(str(w).strip())
        except Exception:
            pass
    text = pytesseract.image_to_string(img, lang=lang, config=cfg).strip()
    mean_conf = sum(confs) / len(confs) if confs else 0.0
    upper = text.upper()

    money_tokens = len(MONEY_RE.findall(text))
    gstin_hits = len(set(GSTIN_LIKE_RE.findall(upper)))
    kw_hits = len(INVOICE_KW_RE.findall(text))
    # Count lines that look like usable structured text (not border garbage)
    clean_lines = sum(1 for ln in text.splitlines() if sum(ch.isalnum() for ch in ln) >= 4)

    # Prioritize full-table retention + readable invoice facts over high-conf truncated headers
    score = (
        0.55 * mean_conf
        + min(45.0, money_tokens * 2.5)
        + min(20.0, gstin_hits * 7.0)
        + min(18.0, kw_hits * 0.9)
        + min(15.0, clean_lines * 0.4)
    )
    # Slight structural tie-breaker for psm=6 (keeps horizontal rows aligned for item-line regexes)
    if psm == 6:
        score += 6.0
    return text, mean_conf, score, money_tokens


def run_ocr(image_path: str) -> dict:
    p = Path(image_path)
    if not p.is_file():
        return {"text": "", "mean_conf": 0.0, "psm": 0, "method": "missing", "money_tokens": 0}
    img = cv2.imread(str(p))
    if img is None:
        return {"text": "", "mean_conf": 0.0, "psm": 0, "method": "decode_failed", "money_tokens": 0}

    best = {"text": "", "mean_conf": 0.0, "psm": 6, "method": "none", "money_tokens": 0, "paper_tint": "white", "score": -1.0}
    paper_tint, variants = preprocess_variants(img)
    best["paper_tint"] = paper_tint
    for v_name, v_img in variants:
        # Always evaluate psm=6 (preserves full table rows); only try psm=4 on nogrid/clean images if money yield is low
        text, conf, sc, mtok = score_ocr(v_img, psm=6, lang="eng")
        if sc > best["score"]:
            best = {
                "text": text,
                "mean_conf": round(conf, 2),
                "psm": 6,
                "method": v_name,
                "money_tokens": mtok,
                "paper_tint": paper_tint,
                "score": round(sc, 2),
            }
        if best["mean_conf"] >= 84.0 and best["money_tokens"] >= 10:
            break
    # Fallback pass with psm=3 only if psm=6 found almost no money tokens (e.g., handwritten/rotated non-tabular memo)
    if best["money_tokens"] < 3:
        for v_name, v_img in variants[:2]:
            text, conf, sc, mtok = score_ocr(v_img, psm=3, lang="eng")
            if sc > best["score"]:
                best = {
                    "text": text,
                    "mean_conf": round(conf, 2),
                    "psm": 3,
                    "method": v_name,
                    "money_tokens": mtok,
                    "paper_tint": paper_tint,
                    "score": round(sc, 2),
                }
    best.pop("score", None)
    return best


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"text": "", "error": "missing image path"}))
        raise SystemExit(1)
    print(json.dumps(run_ocr(sys.argv[1]), ensure_ascii=False))
