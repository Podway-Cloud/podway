#!/usr/bin/env python3
"""Wake an IDLE Claude when a pod message or a chat post for it arrives — no typing into the TUI.

Registered as an `asyncRewake` hook on Stop and SessionStart (wake redesign step 2, 2026-11-12): Claude Code
runs it in the background, and when it exits 2 Claude wakes even while idle, with stderr as the reason. It
polls the same files the Stop hook's inbox nudge reads (relentless-stop.py `_inbox_nudge`, reused, so the
ids are recorded in the same "announced" files and neither side announces them twice).

One instance at a time: a newer run replaces the older one (pid file). A heartbeat file tells the gateway
the watch is alive, so it writes the inbox and types nothing. It ends quietly before Claude's hook timeout;
the next Stop re-arms it, and until then the gateway's short typed line is the fallback.
"""
import importlib.util
import os
import signal
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
PODWAY_DIR = os.path.expanduser("~/.podway")
PID = os.path.join(PODWAY_DIR, "inbox-watch.pid")
BEAT = os.path.join(PODWAY_DIR, "inbox-watch.beat")
POLL_SEC = 3
MAX_SEC = int(os.environ.get("PODWAY_INBOX_WATCH_MAX_SEC", "3500"))  # under the hook timeout (3600)


def _stop_hook():
    spec = importlib.util.spec_from_file_location("relentless_stop", os.path.join(HERE, "relentless-stop.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _take_over() -> None:
    """Replace an older watch (newer wins), then claim the pid file."""
    try:
        old = int(open(PID).read().strip())
        if old != os.getpid() and "inbox-watch" in open(f"/proc/{old}/cmdline", "rb").read().decode(errors="ignore"):
            os.kill(old, signal.SIGTERM)
    except Exception:
        pass
    os.makedirs(PODWAY_DIR, exist_ok=True)
    with open(PID, "w") as f:
        f.write(str(os.getpid()))


def _still_mine() -> bool:
    try:
        return int(open(PID).read().strip()) == os.getpid()
    except Exception:
        return False


def main() -> int:
    try:
        sys.stdin.read()  # the hook payload; not needed
    except Exception:
        pass
    mod = _stop_hook()
    if mod._headless_claude():
        return 0  # a headless `claude -p` run: never watch (it kept the run alive ~1 h) and never take over
    _take_over()
    inbox_nudge = mod._inbox_nudge
    start = time.time()
    while time.time() - start < MAX_SEC and _still_mine():
        with open(BEAT, "w") as f:
            f.write(str(int(time.time())))
        try:
            line = inbox_nudge()
        except Exception:
            line = None
        if line:
            sys.stderr.write(line + "\n")
            return 2  # asyncRewake: wake Claude with this line
        time.sleep(POLL_SEC)
    if _still_mine():  # timed out: drop the heartbeat so the gateway falls back to the typed line at once
        try:
            os.remove(BEAT)
        except OSError:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
