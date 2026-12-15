Effort: S ≤ ½ day, M ≈ 1–2 days. 🔴 = owner approval (Fly secret/deploy, spend, outward).

## 1. Phase 1 — registry, gate, placement (branch multi-box-1, no behaviour change)
- [x] 1.1 `loadIncusBoxes()` env registry + tests (S)
- [x] 1.2 Web + gateway build one IncusProvider per box (S)
- [x] 1.3 Per-box RAM gate + placement (`PODWAY_NEW_POD_BOXES`) + tests proven failing on main (S)
- [x] 1.4 `isIncusProvider()` replaces `=== "incus"` in web (S)
- [x] 1.5 `bootstrap-box.sh` takes `POD_NET` / `WG_ADDR` (S)
- [x] 1.6 control-plane spec updated (archive this change with `--skip-specs`: the main spec already carries it)

## 2. Phase 2 — code for box-2 operations (≈1.5 days)
- [x] 2.1 Per-box bundle URL (`PODWAY_INCUS_<ID>_BUNDLE_URL`, applied in `IncusProvider.applyBundle`); `record-bundle.sh` uploads to box 1 + every host in `scripts/incus/boxes.txt` (M)
- [x] 2.2 `pruneImages` over every box; `promote-image.sh` (the job `build-and-record.sh` launches on box 1) copies the image to every `boxes.txt` box after the boot gate, refuses unless it is on all, then moves `pod-base` on each (M)
- [x] 2.3 Gateway watchdog per box: box 1 exit-on-loss as today, others alert-only (S)
- [x] 2.4 Admin: launch-on-box pick (More options, admins, 2+ boxes), Box column in the admin pods table (2+ boxes), per-box gate on /admin/boxes (S)
- [x] 2.5 `bootstrap-box.sh` finds pool disks via findmnt/lsblk (OS disk partition + whole empty other disk), `DRY_RUN=1` prints the plan (S)
- [x] 2.6 `wg-narrow.sh` (both images): multi-peer `PODWAY_WG_CONF` narrows box 1's `10.77.0.0/24` to `10.77.0.1/32`, warns on a CIDR shared by two peers (S)

## 3. Phase 3 — box-2 bring-up (≈1–2 days, after delivery)
- [ ] 3.1 Bootstrap box 2: `DRY_RUN=1` first and read the plan; then ZFS pool, Incus, `POD_NET=10.201.0 WG_ADDR=10.77.0.11`, trust the client cert (S)
- [ ] 3.2 WG peers: box 2 ↔ gateway, box 2 ↔ web, box 1 ↔ box 2 (S)
- [ ] 3.3 🔴 Fly secrets (staged): `PODWAY_WG_CONF` second peer on web + gateway; `PODWAY_INCUS_BOXES=phx`, `PODWAY_INCUS_PHX_URL`, `_REGION`, `_RAM_GB` (S)
- [ ] 3.4 🔴 Deploy gateway, then web; check `/admin/boxes` shows both, box 1 untouched (S)
- [ ] 3.5 Box units: mem-pressure, watchdog, KSM, ARC cap, images_volume, os-rebuild, isolation (S)
- [ ] 3.6 Backups to the Storage Box (own restic path) + restore test timer (S)
- [ ] 3.7 On box 1: `incus remote add phx https://10.77.0.11:8443`; add `phx 10.201.0.1` to `scripts/incus/boxes.txt`; run podbay-bundles on box 2 + set `PODWAY_INCUS_PHX_BUNDLE_URL`; copy current pod-base + bundles once (S). Box 2's first pod materialises the image's ZFS clone source (no per-box boot gate yet)
- [ ] 3.8 Image promotion to Phoenix without box↔box WireGuard: `boxes.txt` lists `phx 216.106.184.218`. `promote-image.sh` (branch `phx-image-promote`) copies over SSH only: `incus image export $FP` on box 1 → `rsync --partial` to `builder@<host>` (box 1 key `~/.ssh/id_phx_copy`, trusted on Phoenix, tested) → `incus image import` there (same fingerprint) → fingerprint checked; skips a box that already has it; `pod-base` moves on every box only once all have it; `DRY_RUN=1` prints the plan. Remaining: Phoenix `builder` needs `incus-admin` (0asks; `bootstrap-box.sh` now does it), then one real promote (S)
- [x] 3.9 Previews/terminal never block on Incus: the gateway reads `podStatus` (DB + cached pod IP), reconcile runs in the background, one per pod (S)

## 4. Phase 4 — canary (≈1 day)
- [ ] 4.1 test:* pods on box 2: golden path, preview, terminal latency (measure), custom domain, Update, Quick update, backup restore (M)
- [ ] 4.2 Watch box-2 whole-box free RAM for days before raising its ceiling toward 2x (S)

## 5. Phase 5 — open placement
- [ ] 5.1 🔴 Go-live: `PODWAY_NEW_POD_BOXES=phx,incus` (owner decision 2026-12-13: every NEW account to Phoenix, box 1 when Phoenix is full; existing accounts keep their box) (S)
- [ ] 5.2 Specs + runbooks: box-2 SSH in agent-ops-access, shipping (image to every box), deploy (S)

## 6. Phase 6 — pod move between boxes (≈2–3 days, after go-live; design D8b)
- [x] 6.1 Move tool `scripts/incus/move-pod.sh <pod> <box> [--dry-run|--presync-only]` (logic + tests: control-plane `pod-move.ts`): `@move-pre` full `zfs send` box 1 → target over SSH (parallel per dataset) → mark `updating`/`move` → stop → incremental `zfs send -i` → `incus admin recover` on the target → `pods.provider` → start → pod-clone `check` → source renamed `<pod>-moved-<date>`, kept stopped. Hung-update recovery, wake and dormant wake skip a `move`. No admin API route: the web app has no SSH to the boxes (M)
- [x] 6.2 `rollback` (stop target copy, rename source back, provider back, start) + `cleanup` (delete kept source + volumes, target move snapshots, after 3 days or `--force`) (S)
- [ ] 6.3 Measure on test:* pods. Scratch VM done (design D8b "Measured"): 9 GB pre-sync 615 s, running-pod downtime 63 s, rollback 18 s (S)
- [ ] 6.4 🔴 Move the 13-Dec wave accounts' pods (running + suspended) to Phoenix at a quiet hour, owner emails (S)

## 7. Phase 7 — US gateway region — superseded by openspec/changes/per-box-edge (2026-12-14) (≈4–6 days, after the move tool; design D10, design only so far)
- [ ] 7.1 Per-region gateway machines, own WG key each (`PODWAY_WG_CONF_<REGION>`), deploy guard: one machine per region (S)
- [ ] 7.2 fly-replay routing pod → box → region, incl. terminal websockets and custom domains (M)
- [ ] 7.3 Relay links + background sweeps safe with 2 machines (owner → link region; sweep leader or per-box sweeps) (M)
- [ ] 7.4 Region-aware placement: new account → nearest box, capacity fallback (S)
- [ ] 7.5 🔴 Deploy + canary, measure keystroke latency US↔lax↔PHX (S)

## Later (not planned)
- Region picker at launch (M).
