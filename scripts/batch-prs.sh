#!/usr/bin/env bash
# Batch several approved PRs into ONE CI run (owner, 2026-11-06) — the hand-made merge queue for a repo where
# GitHub's merge queue is not offered. Builds batch/<date> from origin/main + each PR's head, signed off, pushes
# it and opens one PR. A conflict stops it: resolve in the printed worktree, then re-run with the rest.
#   scripts/batch-prs.sh 620 622 623
# After the batch is green and merged (merge commit or squash), close the listed PRs as shipped there.
set -euo pipefail
[ $# -ge 2 ] || { echo "usage: $0 <pr> <pr> [...]" >&2; exit 1; }
cd "$(dirname "$0")/.."
name="batch/$(date -u +%Y-%m-%d-%H%M)"; wt="$HOME/.wt/${name//\//-}"
git fetch -q origin main
for n in "$@"; do git fetch -q origin "pull/$n/head:refs/batch-src/$n"; done
git worktree add -q -b "$name" "$wt" origin/main
cd "$wt"
for n in "$@"; do
  if ! git merge -q --no-ff --no-edit "refs/batch-src/$n"; then
    echo "CONFLICT merging #$n — resolve in $wt, commit with -s, then push and open the PR by hand." >&2; exit 1
  fi
  git commit -q --amend -s --no-edit   # sign the merge commit (DCO); --no-ff above makes it a merge commit, never a PR commit
  echo "merged #$n"
done
git push -q -u origin "$name"
list="$(printf '#%s ' "$@")"
gh pr create --head "$name" --base main --title "Batch: $list" \
  --body "One CI run for approved PRs ${list}(scripts/batch-prs.sh). After merge, close them as shipped here."
