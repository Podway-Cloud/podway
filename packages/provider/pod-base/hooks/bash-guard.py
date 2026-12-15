#!/usr/bin/env python3
"""PreToolUse hook (Bash): steer two habits to the pod-aware podway commands (owner, 2026-11-12).

- `rm -r` / `rm -rf` of something under $HOME -> `podway rm` (undoable; Claude 2.1.319 also stops to ask
  before `rm -rf dir/*`, even in bypass mode, which stalled an unattended pod for minutes).
- `pkill -f` / `killall` -> `podway kill` (`pkill -f X` matches the agent's own shell and kills it).
Everything else passes. Fails OPEN: bad input, a parse error, or a pod whose `podway` lacks the
commands (an older bundle) never blocks a command.
"""
import json, os, re, shlex, shutil, sys

RM_MSG = ("Use `podway rm <paths>` instead of `rm -r` here: it is undoable (`podway undo`, kept 7 days) "
          "and never stops to ask. Single files: plain `rm` is fine.")
KILL_MSG = ("Use `podway kill :PORT | PID | name` instead of `pkill -f` / `killall`: it never matches your "
            "own shell and restarts supervised processes the right way.")


def podway_has(cmd: str) -> bool:
    p = shutil.which("podway")
    try:
        return bool(p) and f"cmd_{cmd}()" in open(p, encoding="utf-8", errors="ignore").read()
    except OSError:
        return False


def segments(command: str):
    # Split on ; && || | & and newlines; good enough for agent one-liners (no quoting of separators expected).
    for part in re.split(r"\|\||&&|[;|&\n]", command):
        try:
            toks = shlex.split(part, posix=True)
        except ValueError:
            toks = part.split()
        while toks and (re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", toks[0]) or toks[0] in ("sudo", "command", "nohup", "exec", "time")):
            toks = toks[1:]
        if toks:
            yield toks


def recursive_rm_in_home(toks, home: str) -> bool:
    if os.path.basename(toks[0]) != "rm":
        return False
    flags = [t for t in toks[1:] if t.startswith("-") and t != "--"]
    rec = any(t in ("--recursive",) or (not t.startswith("--") and re.search(r"[rR]", t)) for t in flags)
    if not rec:
        return False
    targets = [t for t in toks[1:] if not t.startswith("-")]
    # Outside $HOME (e.g. /tmp scratch) is left alone: podway rm guards only the home volume.
    return any(not t.startswith("/") or t == home or t.startswith(home + "/") or t.startswith("~") for t in targets)


def kill_habit(toks) -> bool:
    name = os.path.basename(toks[0])
    if name == "killall":
        return True
    return name == "pkill" and any(t == "-f" or (t.startswith("-") and not t.startswith("--") and "f" in t) or t == "--full" for t in toks[1:])


def decide(command: str, home: str, have=podway_has):
    for toks in segments(command):
        if recursive_rm_in_home(toks, home) and have("rm"):
            return RM_MSG
        if kill_habit(toks) and have("kill"):
            return KILL_MSG
    return None


def main() -> None:
    try:
        data = json.load(sys.stdin)
        if data.get("tool_name") != "Bash":
            return
        reason = decide(str((data.get("tool_input") or {}).get("command") or ""), os.path.expanduser("~"))
    except Exception:
        return  # fail open
    if reason:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}}))


if __name__ == "__main__":
    main()
