"""Document OCR + field extraction for freight proof documents.

Two layers:

1. **OCR engine** (``run_ocr``) — turns an uploaded image into raw text. It tries
   the best available *open-source* engine at runtime, in descending order of
   accuracy: PaddleOCR → EasyOCR → Tesseract (pytesseract). All are optional; if
   none is installed the app still runs and the caller falls back to manual entry.
   The heavy imports are lazy so importing this module is always cheap.

2. **Field extraction** (``extract_fields``) — a deterministic parser that pulls
   structured fields (e-way bill, LR/Bilty number, invoice number, vehicle
   number, GSTIN, amount, date) out of the OCR text using Indian-freight-aware
   patterns. This layer needs no engine and is what the test-suite exercises.
"""

from __future__ import annotations

import re
from functools import lru_cache
from io import BytesIO

# --- OCR engine layer -------------------------------------------------------

# Engines are probed in this order; the first that imports and initialises wins.
_ENGINE_ORDER = ("paddleocr", "easyocr", "tesseract")


@lru_cache(maxsize=1)
def _resolve_engine() -> tuple[str, object] | tuple[None, None]:
    """Return (engine_name, engine_handle) for the best installed engine, cached."""
    for name in _ENGINE_ORDER:
        try:
            if name == "paddleocr":
                from paddleocr import PaddleOCR

                return name, PaddleOCR(use_angle_cls=True, lang="en", show_log=False)
            if name == "easyocr":
                import easyocr

                return name, easyocr.Reader(["en"], verbose=False)
            if name == "tesseract":
                import pytesseract  # noqa: F401  (presence check)

                return name, None
        except Exception:
            # Engine not installed or failed to initialise; try the next one.
            continue
    return None, None


def ocr_engine_name() -> str | None:
    """Name of the active OCR engine, or ``None`` if no engine is installed."""
    return _resolve_engine()[0]


def run_ocr(image_bytes: bytes) -> str | None:
    """OCR an image to text using the best available engine.

    Returns ``None`` when no engine is installed (so callers can degrade to
    manual entry) and an empty string when the engine ran but found no text.
    """
    name, handle = _resolve_engine()
    if name is None:
        return None
    try:
        if name == "paddleocr":
            import numpy as np
            from PIL import Image

            image = Image.open(BytesIO(image_bytes)).convert("RGB")
            result = handle.ocr(np.array(image), cls=True)
            lines: list[str] = []
            for page in result or []:
                for entry in page or []:
                    # entry = [box, (text, confidence)]
                    if len(entry) >= 2 and entry[1]:
                        lines.append(str(entry[1][0]))
            return "\n".join(lines)
        if name == "easyocr":
            return "\n".join(str(part) for part in handle.readtext(image_bytes, detail=0))
        if name == "tesseract":
            import pytesseract
            from PIL import Image

            return pytesseract.image_to_string(Image.open(BytesIO(image_bytes)))
    except Exception:
        return ""
    return ""


# --- Field extraction layer (no engine required; fully testable) ------------

# Indian commercial-vehicle plate, e.g. "MH 12 AB 1234" / "MH12AB1234".
_VEHICLE_RE = re.compile(r"\b([A-Z]{2}[\s-]?\d{1,2}[\s-]?[A-Z]{1,3}[\s-]?\d{3,4})\b")
# GSTIN: 2-digit state + 10-char PAN + entity + 'Z' + checksum = 15 chars.
_GSTIN_RE = re.compile(r"\b(\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d])\b")
# E-way bill numbers are 12 digits, usually printed in 4-4-4 groups.
_EWAY_LABELLED_RE = re.compile(r"(?:e-?way|ewb)[^\d]{0,12}(\d[\d\s]{10,15}\d)", re.IGNORECASE)
_EWAY_ANY_RE = re.compile(r"\b(\d{4}\s?\d{4}\s?\d{4})\b")
# Label, optional "No"/"Number", optional separator, then an identifier that must
# contain at least one digit (the lookahead) so we never capture the word "No".
_LR_RE = re.compile(
    r"(?:LR|L\.R|Bilty|Builty|Consignment|CN|GR|G\.R)\b\s*(?:No\.?|Number)?\s*[:#\-]?\s*"
    r"((?=[A-Z0-9\-/]*\d)[A-Z0-9][A-Z0-9\-/]{2,})",
    re.IGNORECASE,
)
_INVOICE_RE = re.compile(
    r"(?:Invoice|Inv|Bill)\b\s*(?:No\.?|Number)?\s*[:#\-]?\s*"
    r"((?=[A-Z0-9\-/]*\d)[A-Z0-9][A-Z0-9\-/]{1,})",
    re.IGNORECASE,
)
_AMOUNT_RE = re.compile(r"(?:Rs\.?|INR|₹)\s*([\d,]+(?:\.\d{1,2})?)", re.IGNORECASE)
_DATE_RE = re.compile(r"\b(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b")

_FIELD_KEYS = (
    "eway_bill",
    "lr_number",
    "invoice_number",
    "vehicle_number",
    "gstin",
    "amount",
    "document_date",
)


def _normalise_digits(value: str) -> str:
    return re.sub(r"\s+", "", value)


def extract_fields(text: str | None) -> dict:
    """Extract structured freight-document fields from OCR text.

    Always returns a dict with every key in ``_FIELD_KEYS`` (value or ``None``),
    so callers and the response schema have a stable shape.
    """
    fields: dict = {key: None for key in _FIELD_KEYS}
    if not text:
        return fields

    upper = text.upper()

    # E-way bill: prefer a value near an "e-way"/"EWB" label, else any 12-digit group.
    eway_match = _EWAY_LABELLED_RE.search(text)
    candidate = None
    if eway_match:
        candidate = _normalise_digits(eway_match.group(1))
    else:
        any_match = _EWAY_ANY_RE.search(text)
        if any_match:
            candidate = _normalise_digits(any_match.group(1))
    if candidate and len(candidate) == 12:
        fields["eway_bill"] = candidate

    vehicle_match = _VEHICLE_RE.search(upper)
    if vehicle_match:
        fields["vehicle_number"] = re.sub(r"[\s-]", "", vehicle_match.group(1))

    gstin_match = _GSTIN_RE.search(upper)
    if gstin_match:
        fields["gstin"] = gstin_match.group(1)

    lr_match = _LR_RE.search(text)
    if lr_match:
        fields["lr_number"] = lr_match.group(1).strip().upper()

    invoice_match = _INVOICE_RE.search(text)
    if invoice_match:
        fields["invoice_number"] = invoice_match.group(1).strip().upper()

    amounts = [int(round(float(value.replace(",", "")))) for value in _AMOUNT_RE.findall(text)]
    if amounts:
        fields["amount"] = max(amounts)

    date_match = _DATE_RE.search(text)
    if date_match:
        fields["document_date"] = date_match.group(1)

    return fields


def suggest_reference(document_name: str, fields: dict) -> str | None:
    """Pick the most relevant extracted field to pre-fill a document's reference."""
    name = (document_name or "").lower()
    if "e-way" in name or "eway" in name or "e way" in name:
        priority = ("eway_bill", "vehicle_number")
    elif "invoice" in name:
        priority = ("invoice_number", "eway_bill")
    elif "pod" in name or "delivery" in name:
        priority = ("lr_number", "vehicle_number", "eway_bill")
    elif "lr" in name or "bilty" in name:
        priority = ("lr_number", "eway_bill")
    elif "waiting" in name:
        priority = ("vehicle_number", "lr_number")
    else:
        priority = ("eway_bill", "lr_number", "invoice_number", "vehicle_number")

    for key in priority:
        value = fields.get(key)
        if value:
            return str(value)
    # Fall back to any populated identifier.
    for key in ("eway_bill", "lr_number", "invoice_number", "vehicle_number"):
        if fields.get(key):
            return str(fields[key])
    return None
