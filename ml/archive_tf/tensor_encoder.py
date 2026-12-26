#!/usr/bin/env python3
"""
Multi-aspect TensorFlow tensor encoder for reference-only import document archives
(BOE, Commercial Invoice, Packing List, Other Invoices).

Emits true structured float32 tensors ready for `tf.constant(...)` & ML pipelines:
- HEADER_META        : shape [1, 128]
- BOE_CUSTOMS_DUTIES : shape [1, 128]
- LOGISTICS_PACKING  : shape [1, 128]
- ITEMS_MATRIX       : shape [N, 64]   (2D tensor: 1 row per item, 64 semantic/numeric features)

Confirmed accounting records remain untouched in ACID PostgreSQL tables.
"""
import hashlib
import json
import re
import sys

import tensorflow as tf


def _hash_tokens_to_vec(text: str, dims: int) -> list[float]:
    vec = [0.0] * dims
    tokens = [t for t in re.split(r"[^a-z0-9]+", (text or "").lower()) if len(t) >= 2]
    # Include unigrams + bigrams for sharper HSN / supplier / item discrimination
    feats = list(tokens) + [f"{tokens[i]}_{tokens[i+1]}" for i in range(len(tokens) - 1)]
    for tok in feats:
        digest = hashlib.blake2b(tok.encode("utf-8"), digest_size=8).digest()
        h = int.from_bytes(digest, "little", signed=False)
        idx = h % dims
        sign = 1.0 if ((h >> 63) & 1) == 0 else -1.0
        vec[idx] += sign
    return vec


def _tf_l2_normalize_2d(rows: list[list[float]], dims: int) -> tf.Tensor:
    if not rows:
        return tf.zeros([0, dims], dtype=tf.float32)
    t = tf.constant(rows, dtype=tf.float32)
    return tf.math.l2_normalize(t, axis=-1)


def _round_tensor(t: tf.Tensor) -> list:
    arr = t.numpy().tolist()

    def _rnd(x):
        if isinstance(x, list):
            return [_rnd(v) for v in x]
        return round(float(x), 6)

    return _rnd(arr)


def encode_payload(payload: dict) -> dict:
    company = payload.get("company") or {}
    boe = payload.get("boe") or {}
    inv = payload.get("invoice") or {}
    pl = payload.get("packingList") or {}
    items = payload.get("items") or []

    header_txt = " ".join(
        str(x or "")
        for x in [
            payload.get("docKind"),
            company.get("name"),
            company.get("gstin"),
            boe.get("boeNo"),
            boe.get("boeDate"),
            inv.get("invoiceNo"),
            inv.get("invoiceDate"),
            inv.get("supplierName"),
            inv.get("currencyCode"),
        ]
    )
    boe_txt = " ".join(
        str(x or "")
        for x in [
            boe.get("boeNo"),
            boe.get("boeDate"),
            boe.get("portCode"),
            boe.get("challanNo"),
            boe.get("totalAssessableValueInr"),
            boe.get("bcdInr"),
            boe.get("swsInr"),
            boe.get("totalIgstInr"),
            boe.get("totalGstTaxableValueInr"),
        ]
    )
    log_txt = " ".join(
        str(x or "")
        for x in [
            pl.get("containerNo"),
            pl.get("blNo"),
            pl.get("blDate"),
            pl.get("portOfDischarge"),
            pl.get("finalDestination"),
            pl.get("cartons"),
            pl.get("grossWeightKg"),
            inv.get("countryOfOrigin"),
            pl.get("fromPincode"),
            pl.get("toPincode"),
        ]
    )

    header_t = _tf_l2_normalize_2d([_hash_tokens_to_vec(header_txt, 128)], 128)
    boe_t = _tf_l2_normalize_2d([_hash_tokens_to_vec(boe_txt, 128)], 128)
    log_t = _tf_l2_normalize_2d([_hash_tokens_to_vec(log_txt, 128)], 128)

    item_rows: list[list[float]] = []
    for it in items[:200]:
        it_txt = " ".join(
            str(x or "")
            for x in [
                it.get("itemName"),
                it.get("rawBoeDescription"),
                it.get("hsnCode"),
                it.get("unit"),
                it.get("altUnit"),
                f"gst_{it.get('gstRate', 0)}",
            ]
        )
        v = _hash_tokens_to_vec(it_txt, 56)
        # Append 8 scaled numeric features so ML models see quantities, rates, taxes & duties directly
        txn = float(it.get("txnAmountInr") or 0.0)
        av = float(it.get("boeAssessableValueInr") or 0.0)
        taxable = float(it.get("gstTaxableValueInr") or 0.0)
        igst = float(it.get("igstOrGstAmountInr") or 0.0)
        bcd = float(it.get("bcdAmountInr") or 0.0)
        sws = float(it.get("swsAmountInr") or 0.0)
        qty = float(it.get("qty") or 0.0)
        gst_rate = float(it.get("gstRate") or 0.0)
        num_t = tf.math.log1p(tf.maximum(tf.constant([qty, txn, av, bcd, sws, taxable, igst, gst_rate], dtype=tf.float32), 0.0))
        num_norm = tf.math.l2_normalize(num_t, axis=-1).numpy().tolist()
        item_rows.append(v + num_norm)

    items_t = _tf_l2_normalize_2d(item_rows, 64)

    return {
        "framework": f"tensorflow-{tf.__version__}",
        "tensors": [
            {
                "aspect": "HEADER_META",
                "shape": header_t.shape.as_list(),
                "dtype": "float32",
                "values": _round_tensor(header_t),
            },
            {
                "aspect": "BOE_CUSTOMS_DUTIES",
                "shape": boe_t.shape.as_list(),
                "dtype": "float32",
                "values": _round_tensor(boe_t),
            },
            {
                "aspect": "LOGISTICS_PACKING",
                "shape": log_t.shape.as_list(),
                "dtype": "float32",
                "values": _round_tensor(log_t),
            },
            {
                "aspect": "ITEMS_MATRIX",
                "shape": items_t.shape.as_list(),
                "dtype": "float32",
                "values": _round_tensor(items_t),
            },
        ],
    }


def main() -> None:
    raw = sys.stdin.read()
    payload = json.loads(raw or "{}")
    if payload.get("mode") == "query":
        dims = int(payload.get("dims") or 128)
        q_t = _tf_l2_normalize_2d([_hash_tokens_to_vec(str(payload.get("text") or ""), dims)], dims)
        print(
            json.dumps(
                {
                    "framework": f"tensorflow-{tf.__version__}",
                    "shape": q_t.shape.as_list(),
                    "dtype": "float32",
                    "values": _round_tensor(q_t),
                }
            )
        )
        return
    print(json.dumps(encode_payload(payload)))


if __name__ == "__main__":
    main()
