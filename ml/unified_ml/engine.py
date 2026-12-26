#!/usr/bin/env python3
"""
Unified 3-Framework ML Hub for EasyAccount ERP:
  - TensorFlow  (multi-aspect float32 tensors & L2 semantic feature spaces)
  - PyTorch     (LayoutLM/BiGRU compatibility, tensor projection & anomaly energy)
  - scikit-learn (TF-IDF semantic classification & IsolationForest outlier detection)

Runs inside isolated `/opt/tf-embed-venv/bin/python` (keeps system Python & eta-usi untouched).
Accepts JSON on stdin with `mode`: health | encode_archive | tax_predict | orchestrate | anomaly_scan.
"""
from __future__ import annotations

import json
import math
import os
import sys
from pathlib import Path

import numpy as np
import sklearn
from sklearn.ensemble import IsolationForest
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity as sk_cosine
import tensorflow as tf
import torch
import torch.nn.functional as F

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
os.environ.setdefault("CUDA_VISIBLE_DEVICES", "-1")

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ml" / "archive_tf"))
sys.path.insert(0, str(ROOT / "ml" / "invoice_pytorch"))

from tensor_encoder import encode_payload as tf_encode_payload  # noqa: E402


def _frameworks_meta() -> dict:
    pyt_layout_ready = (ROOT / "ml" / "invoice_pytorch" / "model.py").exists()
    return {
        "tensorflow": tf.__version__,
        "pytorch": torch.__version__,
        "scikitLearn": sklearn.__version__,
        "numpy": np.__version__,
        "pytorchLayoutModuleReady": pyt_layout_ready,
    }


def _pytorch_tensor_summary(matrix_2d: list[list[float]]) -> dict:
    if not matrix_2d:
        return {"shape": [0, 0], "meanNorm": 0.0, "maxEnergy": 0.0}
    t = torch.tensor(matrix_2d, dtype=torch.float32)
    normed = F.normalize(t, p=2, dim=-1)
    norms = torch.linalg.vector_norm(t, dim=-1)
    # Cosine cohesion relative to batch centroid using PyTorch ops
    centroid = F.normalize(normed.mean(dim=0, keepdim=True), p=2, dim=-1)
    cohesion = torch.matmul(normed, centroid.T).squeeze(-1)
    return {
        "shape": list(t.shape),
        "meanNorm": round(float(norms.mean().item()), 6),
        "maxEnergy": round(float(torch.abs(cohesion).max().item()), 6),
        "centroidCohesionMean": round(float(cohesion.mean().item()), 6),
    }


def _sklearn_item_anomalies(items: list[dict]) -> list[dict]:
    if len(items) < 4:
        return []
    feats = []
    for it in items:
        txn = max(0.0, float(it.get("txnAmountInr") or 0.0))
        av = max(0.0, float(it.get("boeAssessableValueInr") or 0.0))
        taxable = max(0.0, float(it.get("gstTaxableValueInr") or 0.0))
        gst_rate = max(0.0, float(it.get("gstRate") or 0.0))
        ratio_av = av / txn if txn > 0 else 1.0
        ratio_tax = taxable / txn if txn > 0 else 1.0
        feats.append([math.log1p(txn), ratio_av, ratio_tax, gst_rate])
    arr = np.array(feats, dtype=np.float64)
    clf = IsolationForest(n_estimators=64, contamination=0.1, random_state=42)
    preds = clf.fit_predict(arr)
    scores = clf.decision_function(arr)
    flagged = []
    for idx, (pred, sc) in enumerate(zip(preds, scores)):
        if int(pred) == -1:
            flagged.append(
                {
                    "sno": int(items[idx].get("sno") or idx + 1),
                    "itemName": str(items[idx].get("itemName") or ""),
                    "anomalyScore": round(float(-sc), 4),
                    "txnAmountInr": round(float(items[idx].get("txnAmountInr") or 0.0), 2),
                    "gstTaxableValueInr": round(float(items[idx].get("gstTaxableValueInr") or 0.0), 2),
                }
            )
    return flagged


def handle_health() -> dict:
    return {"ok": True, "frameworks": _frameworks_meta()}


def handle_encode_archive(payload: dict) -> dict:
    tf_out = tf_encode_payload(payload)
    items_tensor = next((t for t in tf_out["tensors"] if t["aspect"] == "ITEMS_MATRIX"), None)
    pyt_summary = _pytorch_tensor_summary(items_tensor["values"] if items_tensor else [])
    anomalies = _sklearn_item_anomalies(payload.get("items") or [])
    return {
        "ok": True,
        "frameworks": _frameworks_meta(),
        "tf": tf_out,
        "pytorchSummary": pyt_summary,
        "sklearnAnomalies": anomalies,
    }


def handle_tax_predict(payload: dict) -> dict:
    query = str(payload.get("text") or "").strip()
    candidates = payload.get("candidates") or []
    amount = float(payload.get("amount") or 0.0)
    if not query or not candidates:
        return {"ok": True, "frameworks": _frameworks_meta(), "scores": []}

    corpus = [query] + [str(c.get("corpus") or "") for c in candidates]
    vec = TfidfVectorizer(ngram_range=(1, 2), min_df=1)
    tfidf = vec.fit_transform(corpus)
    sk_sims = sk_cosine(tfidf[0:1], tfidf[1:]).flatten()

    # Fuse scikit-learn TF-IDF similarity with PyTorch softmax + TensorFlow L2 scaling
    amt_boost = math.log1p(max(0.0, amount)) / 20.0
    raw_logits = [float(s) * 3.0 + float(c.get("ruleConfidence") or 0.0) * 2.0 + (amt_boost if c.get("aboveThreshold") else 0.0) for s, c in zip(sk_sims, candidates)]
    pt_probs = F.softmax(torch.tensor(raw_logits, dtype=torch.float32), dim=0).tolist()
    tf_vec = tf.math.l2_normalize(tf.constant([raw_logits], dtype=tf.float32), axis=-1).numpy().tolist()[0]

    scores = []
    for c, sk_s, pt_p, tf_v in zip(candidates, sk_sims, pt_probs, tf_vec):
        scores.append(
            {
                "section": str(c.get("section") or ""),
                "sklearnSimilarity": round(float(sk_s), 4),
                "pytorchProbability": round(float(pt_p), 4),
                "tensorflowNormalizedScore": round(float(tf_v), 4),
            }
        )
    return {"ok": True, "frameworks": _frameworks_meta(), "scores": scores}


def handle_orchestrate(payload: dict) -> dict:
    text = str(payload.get("itemOrNarration") or "")
    amount = max(0.0, float(payload.get("amount") or 0.0))
    payment_mode = str(payload.get("paymentMode") or "BANK").upper()
    is_cash_risk = payment_mode == "CASH" and amount > 10000

    # TensorFlow numeric feature encoding
    tf_feats = tf.math.l2_normalize(
        tf.constant([[math.log1p(amount), 1.0 if is_cash_risk else 0.0, len(text) / 100.0, 1.0 if payload.get("isInterState") else 0.0]], dtype=tf.float32),
        axis=-1,
    )
    # PyTorch linear projection risk energy (deterministic unit weights for repeatable audit scoring)
    pt_x = torch.tensor(tf_feats.numpy(), dtype=torch.float32)
    pt_w = torch.tensor([[0.35], [0.55], [0.05], [0.05]], dtype=torch.float32)
    pt_score = float(torch.sigmoid(torch.matmul(pt_x, pt_w)).item())

    # scikit-learn baseline anomaly check against synthetic statutory anchors
    anchors = np.array(
        [
            [math.log1p(500), 0.0, 0.25, 0.0],
            [math.log1p(5000), 0.0, 0.4, 0.0],
            [math.log1p(25000), 0.0, 0.6, 1.0],
            [math.log1p(120000), 0.0, 0.8, 1.0],
            [math.log1p(500000), 0.0, 1.0, 1.0],
        ],
        dtype=np.float64,
    )
    cur = np.array([[math.log1p(amount), 1.0 if is_cash_risk else 0.0, len(text) / 100.0, 1.0 if payload.get("isInterState") else 0.0]], dtype=np.float64)
    iso = IsolationForest(n_estimators=48, contamination=0.15, random_state=42).fit(anchors)
    sk_anomaly = int(iso.predict(cur)[0]) == -1

    return {
        "ok": True,
        "frameworks": _frameworks_meta(),
        "fusedRiskScore": round(pt_score, 4),
        "sklearnAnomalyFlag": sk_anomaly,
        "tensorflowVector": [round(float(x), 6) for x in tf_feats.numpy()[0].tolist()],
        "cashSec40A3Flag": is_cash_risk,
    }


def main() -> None:
    req = json.loads(sys.stdin.read() or "{}")
    mode = str(req.get("mode") or "health")
    if mode == "health":
        out = handle_health()
    elif mode == "encode_archive":
        out = handle_encode_archive(req.get("payload") or {})
    elif mode == "tax_predict":
        out = handle_tax_predict(req)
    elif mode == "orchestrate":
        out = handle_orchestrate(req)
    elif mode == "anomaly_scan":
        out = {
            "ok": True,
            "frameworks": _frameworks_meta(),
            "anomalies": _sklearn_item_anomalies(req.get("items") or []),
        }
    else:
        out = {"ok": False, "error": f"Unknown mode: {mode}"}
    print(json.dumps(out))


if __name__ == "__main__":
    main()
