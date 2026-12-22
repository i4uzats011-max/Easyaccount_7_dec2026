"""PyTorch multi-modal models for classifying invoice layouts and extracting BIO fields."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional

import torch
import torch.nn as nn

BIO_TAGS: List[str] = [
    "O",
    "B-PARTY_NAME",
    "I-PARTY_NAME",
    "B-GSTIN",
    "B-INV_NO",
    "B-INV_DATE",
    "B-ITEM_DESC",
    "I-ITEM_DESC",
    "B-HSN",
    "B-QTY",
    "B-UNIT",
    "B-RATE",
    "B-GST_PCT",
    "B-TAXABLE",
    "B-TOTAL",
]

LAYOUT_FORMATS: List[str] = [
    "TALLY_BOXED",
    "DISTRIBUTOR_GRID",
    "GST_THERMAL",
    "EXPORT_CUSTOMS",
    "SAAS_MODERN",
]


class SpatialTokenEmbedding(nn.Module):
    """Combines hashed token IDs, character shape signals, and 2D normalized bbox [x0, y0, x1, y1]."""

    def __init__(self, vocab_size: int = 8192, d_model: int = 192) -> None:
        super().__init__()
        self.token_emb = nn.Embedding(vocab_size, d_model // 2, padding_idx=0)
        self.bbox_proj = nn.Sequential(
            nn.Linear(6, d_model // 2),
            nn.LayerNorm(d_model // 2),
            nn.GELU(),
        )
        self.norm = nn.LayerNorm(d_model)
        self.dropout = nn.Dropout(0.1)

    def forward(self, token_ids: torch.Tensor, spatial_feats: torch.Tensor) -> torch.Tensor:
        # token_ids: (B, L), spatial_feats: (B, L, 6) = [x0, y0, x1, y1, width, height] in [0, 1]
        tok_vec = self.token_emb(token_ids)
        box_vec = self.bbox_proj(spatial_feats)
        return self.dropout(self.norm(torch.cat([tok_vec, box_vec], dim=-1)))


class InvoiceFormatClassifierNet(nn.Module):
    """Lightweight CNN classifying invoice visual layout format from grayscale page thumbnail."""

    def __init__(self, num_classes: int = len(LAYOUT_FORMATS)) -> None:
        super().__init__()
        self.backbone = nn.Sequential(
            nn.Conv2d(1, 24, kernel_size=5, stride=2, padding=2),
            nn.BatchNorm2d(24),
            nn.ReLU(inplace=True),
            nn.MaxPool2d(2),
            nn.Conv2d(24, 48, kernel_size=3, stride=2, padding=1),
            nn.BatchNorm2d(48),
            nn.ReLU(inplace=True),
            nn.Conv2d(48, 96, kernel_size=3, stride=2, padding=1),
            nn.BatchNorm2d(96),
            nn.ReLU(inplace=True),
            nn.AdaptiveAvgPool2d((1, 1)),
        )
        self.head = nn.Linear(96, num_classes)

    def forward(self, page_image: torch.Tensor) -> torch.Tensor:
        feats = self.backbone(page_image).flatten(1)
        return self.head(feats)


class InvoiceLayoutTaggerNet(nn.Module):
    """
    LayoutLM-style compact PyTorch Transformer + BiGRU sequence tagger.
    Accepts OCR/PDF word tokens + normalized bounding boxes and predicts BIO invoice tags.
    """

    def __init__(
        self,
        vocab_size: int = 8192,
        d_model: int = 192,
        nhead: int = 6,
        num_layers: int = 3,
        num_tags: int = len(BIO_TAGS),
    ) -> None:
        super().__init__()
        self.embeddings = SpatialTokenEmbedding(vocab_size=vocab_size, d_model=d_model)
        encoder_layer = nn.TransformerEncoderLayer(
            d_model=d_model,
            nhead=nhead,
            dim_feedforward=d_model * 2,
            dropout=0.1,
            activation="gelu",
            batch_first=True,
        )
        self.encoder = nn.TransformerEncoder(encoder_layer, num_layers=num_layers)
        self.seq_gru = nn.GRU(
            input_size=d_model,
            hidden_size=d_model // 2,
            num_layers=1,
            batch_first=True,
            bidirectional=True,
        )
        self.classifier = nn.Linear(d_model, num_tags)

    def forward(
        self,
        token_ids: torch.Tensor,
        spatial_feats: torch.Tensor,
        attention_mask: Optional[torch.Tensor] = None,
    ) -> torch.Tensor:
        x = self.embeddings(token_ids, spatial_feats)
        src_key_padding_mask = ~attention_mask.bool() if attention_mask is not None else None
        x = self.encoder(x, src_key_padding_mask=src_key_padding_mask)
        x, _ = self.seq_gru(x)
        return self.classifier(x)


def hash_token_id(token: str, vocab_size: int = 8192) -> int:
    """Deterministic feature-hashing into [1, vocab_size - 1] preserving 0 for PAD."""
    clean = token.strip().lower()
    if not clean:
        return 0
    h = 2166136261
    for ch in clean:
        h ^= ord(ch)
        h = (h * 16777619) & 0xFFFFFFFF
    return (h % (vocab_size - 1)) + 1


@dataclass
class CheckpointBundle:
    tagger: InvoiceLayoutTaggerNet
    format_clf: InvoiceFormatClassifierNet
    tag_to_id: Dict[str, int]


def save_checkpoint(path: str | Path, tagger: InvoiceLayoutTaggerNet, format_clf: InvoiceFormatClassifierNet) -> None:
    torch.save(
        {
            "tagger_state": tagger.state_dict(),
            "format_state": format_clf.state_dict(),
            "tags": BIO_TAGS,
            "formats": LAYOUT_FORMATS,
        },
        Path(path),
    )


def load_checkpoint(path: str | Path, device: str = "cpu") -> CheckpointBundle:
    tagger = InvoiceLayoutTaggerNet().to(device)
    format_clf = InvoiceFormatClassifierNet().to(device)
    ckpt_path = Path(path)
    if ckpt_path.exists():
        data = torch.load(ckpt_path, map_location=device, weights_only=True)
        tagger.load_state_dict(data["tagger_state"])
        format_clf.load_state_dict(data["format_state"])
    tagger.eval()
    format_clf.eval()
    return CheckpointBundle(
        tagger=tagger,
        format_clf=format_clf,
        tag_to_id={t: idx for idx, t in enumerate(BIO_TAGS)},
    )
