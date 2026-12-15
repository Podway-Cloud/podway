## Context

One Incus box today: podbay-box-1 (Germany, 128 GB, pods on 10.200.0.0/24, Incus API on 10.77.0.1:8443
over WireGuard). Fly apps in `fra`: `podway-gateway` (exactly ONE machine, enforced by
`deploy-app.sh`; holds the WireGuard link, proxies previews/terminals to pod IPs, runs the reconcile
sweep) and `podway-web` (runs the durable provisioner; also on WireGuard to reach the Incus API).
Box 2: GTHost Phoenix, Supermicro, Ubuntu 24.04, no RAID, free disk space for ZFS.

Already multi-box-ready: every pod call goes through `providerFor(rec.provider)`; pod IPs are read live
from Incus (`pickPrimaryIpv4`), never stored; `getBoxStats()` and `listProviderPods()` loop over all
providers, so /admin/boxes lists box 2 once it is registered.

## Goals / Non-Goals

Goals: run pods on box 2 with the same image, gate, backups and ops as box 1; zero behaviour change
until box 2 is configured; keep existing users on box 1.
Non-goals (now): moving pods between boxes; a region picker; a US gateway; per-box image versions.

## Decisions

### D1. Box registry = env, box = provider
`loadIncusBoxes()` (packages/provider/src/incus/config.ts). Box 1 = provider `incus` from the existing
`PODWAY_INCUS_*` + `PODWAY_BOX_RAM_GB`. `PODWAY_INCUS_BOXES=phx` adds provider `incus-phx` from
`PODWAY_INCUS_PHX_URL` (required) and `_CLIENT_CERT/_CLIENT_KEY/_REGION/_RAM_GB` (box 1 fallback; one
client cert trusted on both boxes = no new cert secrets). Pool, image alias/digest and pod defaults are
shared. Web and gateway build one `IncusProvider` per box.
- Why env, not a DB table: two boxes, Fly secrets already hold box 1's endpoint/certs, and a box added
  without a deploy is not a real need. A `boxes` table is the upgrade path at ~4+ boxes.
- Why provider name: `pods.provider` already routes everything — no migration, and the box is visible
  on every row. `isIncusProvider()` (`@podway/shared/boxes`) replaces the three `=== "incus"` checks.

### D2. Per-box subnet and tunnel address
Box 2: pods 10.201.0.0/24 (bridge 10.201.0.1), tunnel address 10.77.0.11 on the shared 10.77.0.0/24,
Incus API `https://10.77.0.11:8443`. `bootstrap-box.sh` takes `POD_NET=10.201.0 WG_ADDR=10.77.0.11`
(nothing else in code hardcodes 10.200). The pod isolation nft rule follows `POD_NET`.

### D3. Per-box RAM gate
`assertRamFits` gates the pod's own box: sum of provisioning/running/waking pods whose provider resolves
to that box, against that box's ceiling (`PODWAY_INCUS_<ID>_RAM_GB`; box 1 keeps `PODWAY_BOX_RAM_GB`).
Unknown providers resolve to box 1, exactly as `providerFor` does, so with one box the sum is all pods
(unchanged). Box 2's ceiling starts conservative (~1x RAM) and is raised to the 2x overcommit after
days of whole-box free-RAM data (measure-whole-box-memory), never set 1:1 permanently.

### D4. Placement
1. Account has pods → box of its newest pod (a user's pods stay on one box, so pod-to-pod messaging,
   custom domains and support stay simple; existing users stay on box 1).
2. New account → first box in `PODWAY_NEW_POD_BOXES` with room; none with room → first box, refused
   by the gate (same UX as a full box today). Unset → box 1.
3. Resize and resume stay on the pod's box. No spill-over of an existing account to another box
   (that would split one user across continents silently). Revisit with a region picker.
Rollout: unset (all box 1) → test pods pinned to box 2 (admin launch-on-box) → go-live with
**`PODWAY_NEW_POD_BOXES=phx,incus`** (owner decision 2026-12-13): EVERY new account goes to Phoenix, box 1
only when Phoenix is full; existing accounts keep their box. Entries may be box ids (`phx`) or provider
names (`incus-phx`); an unknown entry is logged and ignored (`parseNewPodBoxes`).

### D5. Networking: ONE Frankfurt gateway, a second WireGuard peer (owner's option C)
Fly side (`PODWAY_WG_CONF` on BOTH podway-gateway and podway-web, one wg0, one key): add
`[Peer] box-2 pubkey, Endpoint <phx-ip>:51820, AllowedIPs = 10.77.0.11/32, 10.201.0.0/24`. Box 1's
peer must be narrowed to `10.77.0.1/32, 10.200.0.0/24` if it currently claims all of 10.77.0.0/24
(overlapping AllowedIPs would steal box 2's tunnel address — CHECK the live secret first). Box 2's
wg0 lists the gateway (10.77.0.2) and web peers. `wg-up.sh` already sets keepalive on every peer.
- Terminals (websockets), previews, custom domains, preview address cache, relay: unchanged — the
  gateway resolves `providerForPod(id).podAddress()` → a 10.201 IP → routed through the box-2 peer.
  Custom-domain certs stay on podway-gateway (Fly anycast); nothing per-box.
- Control plane: web (fra) reaches box 2's Incus API at 10.77.0.11:8443 over the same tunnel. No
  public Incus API.
- The single-machine gateway invariant is kept.
- **Latency trade-off (accepted):** Frankfurt↔Phoenix RTT ≈ 150 ms. A US user on a Phoenix pod pays
  user→Fly edge→fra (~100 ms from the US west) + fra→PHX (~150 ms) ≈ 250 ms per keystroke echo, vs
  ~30 ms with a US gateway; an EU user on a Phoenix pod ≈ 170 ms. Previews: each new request pays the
  extra 150 ms (keep-alive to the pod avoids repeat TCP setup). Claude/Codex agent work itself runs
  on the pod and is unaffected; pod egress is a US IP.
- **A US gateway later does not redo this.** Box is already on every pod row; the later step is a
  gateway machine in a US region (likely Fly `lax`, else `sjc`/`dfw`; confirm with `fly platform regions` then) with its own WireGuard
  identity peered only to box 2, plus a `fly-replay: region=…` answer from any gateway machine for a
  pod whose box is elsewhere (terminal websockets replay before upgrade). That needs: relaxing the
  one-machine invariant, per-machine WG keys, and moving the reconcile sweep to one leader. None of
  D1–D4 changes.

### D6. Box-to-box link (images, bundles)
A WireGuard peer box 1 ↔ box 2 (10.200/24 ↔ 10.201/24, tunnel IPs only). Used for:
- **Images:** after `build-and-record.sh` publishes on box 1, `incus image copy local:<fp> box2:
  --alias pod-base` (an `incus remote` over the tunnel). Same fingerprint ⇒ `PODWAY_INCUS_IMAGE_DIGEST`
  stays single. `promote-image.sh` refuses to promote until the fingerprint exists on every box.
  **Superseded (task 3.8):** there is no box↔box tunnel to Phoenix, so the copy is `incus image export` →
  `rsync` over SSH to `builder@<boxes.txt host>` → `incus image import` (same fingerprint).
- **Bundles:** `PODWAY_BUNDLE_BASE_URL` (http://10.200.0.1:8444) is fetched BY THE POD. Box-2 pods
  must not cross the Atlantic per update: run `podbay-bundles` on box 2 and add a per-box bundle URL
  (`PODWAY_INCUS_<ID>_BUNDLE_URL`); `build-bundle.sh` rsyncs to both.

### D7. Ops on box 2
Box units installed by hand as on box 1 (scripts/incus/box/README.md): podway-mem-pressure,
podway-incus-watchdog, KSM, ZFS ARC cap, `storage.images_volume` on the pool, docker/incus limits,
podbay-os-rebuild timer, isolation unit. Backups: `backup-to-storagebox.sh` + timers with a separate
restic repo path (`/box2/…`) on the same Storage Box; restore test timer too. Night update and
mem-pressure act per pod through provider routing — no change. Gateway Incus watchdog: today it
exits the gateway when box 1's API is lost; for box 2 it must ALERT only (a Phoenix outage must not
restart the gateway serving Germany). `pruneImages` must prune every box, not the first.
Admin: /admin/boxes lists both (distinct `_REGION` = name); add a Box column to the admin pods table.

### D8. Self-host
Unaffected: `local` provider, no `PODWAY_INCUS_*`, `loadIncusBoxes()` returns []. No migration.

### D8b. Pod move between boxes (phase 6, after go-live — owner 2026-12-13)
Purpose: move the 13-Dec wave accounts' pods (running AND suspended) from box 1 to Phoenix at a quiet
hour. Admin-only tool, one ACCOUNT at a time (an account's pods stay together, D4).
- Per pod: mark `updating` (cockpit full-page state, no owner actions) → stop the instance → copy the
  instance + its home volume to the target box (`incus copy <box1>:<pod> <box2>:<pod> --mode push`
  over the box-to-box tunnel with `--instance-only` off; home volume via `incus storage volume copy`;
  same pool name `podbay` on both, so device configs stay valid; ZFS send underneath) → set
  `pods.provider` to the target box → start on the target → reconcile until the agent answers →
  restore the prior status (a suspended pod is copied and left stopped).
- The SOURCE is kept, stopped, until the move is verified (agent /healthz, preview answers, owner's
  files present by size/count) — then deleted by a second, explicit step. Rollback before that step =
  set `pods.provider` back and start the source.
- Downtime ≈ copy time: a 10 GB home over the tunnel at ~40 MB/s ≈ 4–5 min (measure on a test pod
  first; incremental `zfs send` of a pre-copied snapshot while running cuts this to the delta if needed).
- Custom domains, preview URLs, messages, backups: keyed by pod id, unchanged; the pod's IP changes and
  is read live. Backups switch to box 2's restic path from the next night. Owner email before/after.

- **As built (2026-12-13):** `scripts/incus/move-pod.sh <pod> <box> [--dry-run|--presync-only]`, `rollback`,
  `cleanup`; logic + tests in control-plane `pod-move.ts`; operator-run from podway dev (prod `DATABASE_URL`).
  Transfer is raw ZFS, not Incus migration (Incus 6.0.0 `--refresh` re-sent whole disks, and daemon-to-daemon
  push died with `tls: bad record MAC`): box 1 snapshots `@move-pre` of the instance's datasets (config fs,
  root zvol, every custom volume) and pipes `zfs send -c -p` over SSH to `sudo zfs recv -u` on the target,
  one stream per dataset in parallel; after the stop `@move-<ms>` and `zfs send -i @move-pre` (the delta);
  then `incus admin recover` on the target registers the instance + volumes from the instance's own
  backup.yaml — same name, config, limits, MAC (a dry pass first; it refuses if recover would import anything
  else). `--presync-only` runs the full send hours ahead; the quiet-hour move then sends only the delta.
- **Measured (scratch VM, 2026-12-13):** ~9 GB (4.6 GB root + 4.3 GB random home) pre-sync box 1 → Phoenix
  615 s (~15 MB/s over 3 parallel streams; one stream ≈ 5 MB/s at 140 ms RTT). Move of the running pod with
  a 300 MB write after the pre-sync: stop 2 s, delta send 32 s, recover 6 s, start + agent /healthz 23 s =
  **63 s downtime**; checksums, MAC and the last write matched on Phoenix (new IP 10.201.x). Rollback: 7 s
  + 11 s to healthy on box 1.

### D10. US gateway region (phase 7, design only)
**Superseded 2026-12-14 by `per-box-edge`:** the preview/custom-domain data path moves onto each box
(visitor ↔ box directly), so no second Fly gateway region is needed. Kept below for the record.
Today: exactly ONE gateway machine, enforced by `deploy-app.sh`, because every machine gets the same
WireGuard identity from `PODWAY_WG_CONF` (two machines with one key fight over one tunnel endpoint) and
because the gateway holds per-process state. Phase 7 replaces that invariant with **one gateway
machine per box region**:
- **Machines:** `fra` for box 1, a US region near Phoenix (`lax`, else `sjc`; check `fly platform
  regions` then). Each machine has its OWN WireGuard key and peers ONLY with its local box (fra ↔ box 1,
  lax ↔ box 2). Per-machine keys: `PODWAY_WG_CONF_<REGION>` secrets, `wg-up.sh` picks by `FLY_REGION`.
  Web keeps reaching every box's Incus API (it runs the provisioner) — its own peers to all boxes, as now.
- **Routing:** a request lands on the nearest Fly edge → any gateway machine. It resolves pod → box →
  region (pod id from the host name or custom-domain lookup; box from `pods.provider`; region from
  `PODWAY_INCUS_<ID>_REGION`→Fly region map) and, if the pod's box is not local, answers
  `fly-replay: region=<r>` so Fly re-sends it to the right machine. Terminal websockets replay BEFORE
  the upgrade (replay works on the initial HTTP request). Custom domains: same lookup by Host; certs stay
  on the app (Fly anycast), so any machine terminates TLS. Cache the pod→region answer per machine.
- **Per-machine state must be safe with 2 machines:** each pod is served by exactly ONE machine (its
  region), so pod-keyed state stays local and correct — `PodControlHub` connections, preview address
  and badge caches, `customHostCache`, the pod IP cache. Owner-keyed state that spans boxes is the hard
  part: `RelayRegistry` (an owner's relay link is one websocket to ONE machine, but their pods may be
  on either box) → route relay fetches through the machine holding the link (replay by owner → link
  region, recorded in the DB on connect) or keep relay links on `fra` only. Sessions/auth cookies are
  stateless (signed) — fine. Background sweeps (reconcile, night update, uptime, stall reminders,
  watchdogs) must run ONCE: a leader (a DB advisory lock) or each machine sweeps only its own box.
- **Placement becomes region-aware:** a new account goes to the box nearest the user (Fly-Region /
  geo of the sign-up request), with capacity fallback to the other box (the D4 gate rules); an account
  still never splits across boxes.
- **Effort:** M–L ≈ 4–6 days: per-region WG + deploy guard (1), replay routing incl. websockets and
  custom domains + tests (1.5), relay ownership (1), sweep leader (0.5–1), region-aware placement (0.5),
  canary + latency measurement (1).

## Risks / Trade-offs

- **Removing a box with pods on it** (unsetting `PODWAY_INCUS_BOXES`) makes those pods resolve to box 1
  → every op fails with "instance not found". Rollback = unset `PODWAY_NEW_POD_BOXES` only (stops new
  placements); never deregister a box that still has pods.
- **WG AllowedIPs overlap** on the Fly side (D5) — would cut box 1 off. Edit the secret with the live
  config in hand; stage the secret (`--stage`) and roll with one deploy (gateway-stuck-replacing).
- **Box 2 OS disk is not mirrored** (no RAID): disk-1 loss = reinstall the OS; pod data lives on the
  ZFS pool. Keep bootstrap reproducible; pod homes are backed up nightly.
- **One gateway now carries the transatlantic hop**; a box-2 network blip shows as stalled terminals
  for Phoenix pods only. Per-box alert-only watchdog.
- **GTHost is a new vendor**: unknown support/IPMI quality; ask for IPMI before go-live.
- **Image drift between boxes**: promote gated on presence on all boxes.

## Rollback per step
Code (phase 1): inert without `PODWAY_INCUS_BOXES`; revert the commit. WG peer: remove the `[Peer]`
from the secret. Placement: unset `PODWAY_NEW_POD_BOXES`. Box 2 itself: only after its pods are gone.
