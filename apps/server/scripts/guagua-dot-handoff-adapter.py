"""Versioned handoff action adapter for the existing fixed guagua-dot CLI.

This module is intentionally transport-free: install into the existing trusted
helper and inject its existing authenticated socket request callback. It cannot
choose a socket, access credentials, start a process or execute the input.
"""
import json
import re
import unicodedata

MAX_INPUT_BYTES = 8192
MAX_TEXT_BYTES = 4096
IDENTIFIER = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}\Z")


def handoff(raw: bytes, authenticated_request):
    """Return the server response using the existing fixed transport only."""
    if len(raw) > MAX_INPUT_BYTES or raw.count(b"\n") > 1:
        return {"error": "invalid_request"}
    try:
        value = json.loads(raw)
        if not isinstance(value, dict) or set(value) != {"requestId", "kind", "text"}:
            return {"error": "invalid_request"}
        request_id, kind, text = value["requestId"], value["kind"], value["text"]
        if (
            not isinstance(request_id, str) or not IDENTIFIER.fullmatch(request_id)
            or kind not in ("plan", "suggestion", "todo")
            or not isinstance(text, str) or not text.strip()
            or len(text.encode("utf-8")) > MAX_TEXT_BYTES
            or any(unicodedata.category(c) in ("Cc", "Cf") and c not in "\n\t" for c in text)
        ):
            return {"error": "invalid_request"}
    except (ValueError, TypeError, UnicodeError):
        return {"error": "invalid_request"}
    return authenticated_request("handoff", value)
