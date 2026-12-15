#!/usr/bin/env python3
"""Turn a secret asked for in CHAT into a real request on the Secrets tab.

Agents keep asking for a key in prose ("add OPENAI_API_KEY here: …?tab=secrets") without running
`podway secrets request`, so the tab shows no input and the owner types the key name by hand (owner
reports 2026-11-23 and 11-24). A rule did not stop it. This hook does the request for them.

Runs as a Claude Code Stop hook (hook JSON on stdin, last reply read from the transcript) and as the
Codex `notify` program (JSON as the last argv, "last-assistant-message"). It only ever ADDS a request
for a key that is named next to a Secrets-tab mention, not set, and not already requested. It never
blocks, never prints, and never fails the turn.
"""

import json
import os
import re
import sys
import urllib.request

ASKS = re.compile(r"tab=secrets|secrets tab|secrets page", re.I)
KEY = re.compile(r"\b[A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9]\b")
SECRETS_ENV = os.environ.get("PODWAY_SECRETS_ENV", "/etc/podway/secrets.env")
REQUESTS = os.environ.get("PODWAY_SECRET_REQUESTS", os.path.expanduser("~/.podway/secret-requests.json"))
PORT = os.environ.get("PODWAY_AGENT_PORT", "8080")
MAX_KEYS = 5


def keys_to_request(text: str, have: set[str]) -> list[str]:
    if not text or not ASKS.search(text):
        return []
    out = []
    for k in KEY.findall(text):
        if k not in have and k not in out:
            out.append(k)
    return out[:MAX_KEYS]


def _set_keys() -> set[str]:
    have = set()
    try:
        for line in open(SECRETS_ENV, encoding="utf-8", errors="replace"):
            k = line.strip().removeprefix("export ").split("=", 1)[0]
            if k:
                have.add(k)
    except Exception:
        pass
    try:
        have |= {r.get("key") for r in json.load(open(REQUESTS)) if isinstance(r, dict)}
    except Exception:
        pass
    return have


def _last_reply(transcript: str) -> str:
    """The text of the last assistant message in a Claude transcript."""
    try:
        lines = open(transcript, encoding="utf-8", errors="replace").readlines()[-200:]
    except Exception:
        return ""
    for line in reversed(lines):
        try:
            d = json.loads(line)
        except Exception:
            continue
        msg = d.get("message") or {}
        if d.get("type") == "user" and msg.get("role") == "user" and isinstance(msg.get("content"), str):
            return ""          # the owner spoke after the last reply: nothing to catch
        if msg.get("role") != "assistant":
            continue
        content = msg.get("content")
        text = content if isinstance(content, str) else "".join(
            b.get("text", "") for b in content or [] if isinstance(b, dict) and b.get("type") == "text")
        if text.strip():
            return text
    return ""


def _request(key: str) -> None:
    body = json.dumps({"key": key, "description": "Asked for in chat"}).encode()
    req = urllib.request.Request(f"http://127.0.0.1:{PORT}/secret-request", data=body,
                                 headers={"content-type": "application/json"}, method="POST")
    urllib.request.urlopen(req, timeout=5).read()


def main() -> int:
    try:
        if len(sys.argv) > 1:                       # Codex notify: the event JSON is the last argument
            text = json.loads(sys.argv[-1]).get("last-assistant-message") or ""
        else:                                       # Claude Stop hook
            raw = sys.stdin.read()
            text = _last_reply((json.loads(raw) if raw.strip() else {}).get("transcript_path") or "")
        for k in keys_to_request(text, _set_keys()):
            _request(k)
    except Exception:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
