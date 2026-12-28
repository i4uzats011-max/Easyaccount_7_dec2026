#!/usr/bin/env bash
# Isolated VPS Installer for Multi-Format Document Extraction & ML Pipeline.
# Creates /opt/myaccount-ml-venv (zero effect on /opt/tf-embed-venv, /opt/wa-venv, system Python, or port 3000).
# Usage: bash deploy/install-doc-pipeline-vps.sh [--with-torch] [--with-java]
set -euo pipefail

VENV_DIR="/opt/myaccount-ml-venv"
REQ_FILE="/var/www/myaccount-erp-v2/ml/invoice_pytorch/requirements_pipeline.txt"
WITH_TORCH=0
WITH_JAVA=0

for arg in "$@"; do
  case "$arg" in
    --with-torch) WITH_TORCH=1 ;;
    --with-java) WITH_JAVA=1 ;;
  esac
done

echo "=== 1. Ensuring system OCR & PDF dependencies ==="
if command -v apt-get >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  PKGS=(python3-venv python3-pip poppler-utils tesseract-ocr tesseract-ocr-eng tesseract-ocr-hin libgl1 libglib2.0-0)
  if [ "$WITH_JAVA" -eq 1 ]; then
    PKGS+=(default-jre-headless)
  fi
  apt-get install -y -qq "${PKGS[@]}"
fi

echo "=== 2. Creating / reusing isolated virtualenv ${VENV_DIR} ==="
if [ ! -d "${VENV_DIR}" ]; then
  python3 -m venv "${VENV_DIR}"
fi
"${VENV_DIR}/bin/pip" install --upgrade pip wheel setuptools -q

echo "=== 3. Installing document extraction, Excel, validation & PostgreSQL libraries ==="
"${VENV_DIR}/bin/pip" install -q -r "${REQ_FILE}"

if [ "$WITH_TORCH" -eq 1 ]; then
  echo "=== 4. Installing PyTorch CPU wheel (no CUDA bloat) ==="
  "${VENV_DIR}/bin/pip" install -q --index-url https://download.pytorch.org/whl/cpu torch torchvision
fi

echo "=== 5. Verifying all imports ==="
"${VENV_DIR}/bin/python" - <<'PY'
import importlib.util as u, json
pkgs = [
    "pdfplumber", "fitz", "pypdf", "tabula", "tika",
    "pytesseract", "cv2", "PIL", "pandas", "openpyxl",
    "numpy", "pydantic", "sklearn", "psycopg2", "sqlalchemy", "requests",
    "torch", "torchvision",
]
report = {p: bool(u.find_spec(p)) for p in pkgs}
print(json.dumps(report, indent=2))
missing_core = [p for p in ["pdfplumber", "fitz", "pypdf", "pytesseract", "cv2", "PIL", "pandas", "openpyxl", "numpy", "pydantic", "sklearn", "psycopg2", "sqlalchemy", "requests"] if not report[p]]
if missing_core:
    raise SystemExit(f"Missing core packages: {missing_core}")
PY

echo "DONE: Isolated ML pipeline venv ready at ${VENV_DIR}"
