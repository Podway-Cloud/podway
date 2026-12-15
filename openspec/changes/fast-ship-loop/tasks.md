## 1. Less waiting in CI (D8)

- [x] 1.1 `ci.yml`: add `pull_request` types `opened, synchronize, reopened, ready_for_review`; skip every job on a draft PR. Verify: a push to a draft PR starts no run; marking it ready starts one.
- [x] 1.2 Move the coverage step from `build-test` to a nightly-only job. Verify: a PR's `build-test` log has no coverage step; the nightly run uploads `coverage-summary`.
- [x] 1.3 `build-test` `timeout-minutes` 15 → 25. Verify: the value in `ci.yml`.
- [ ] 1.4 Skip `playwright install --with-deps` when the pinned browsers are already in the runner cache. Verify: the second e2e run logs "cached".
- [ ] 1.5 GTM opens its PRs as drafts by default (owner tells GTM); confirm its next PR starts as a draft.

## 2. Two-layer image (D1, D2)

Implemented on branch `feat/two-layer-image` (2.1–2.5, 2.8 code). Verified on 2 real builds on 2026-11-02: 0.8.76 (cold, OS layer built: 24 min) and 0.8.77 (both caches hit: 12 min); both passed the golden-path gate.

- [x] 2.1 Split `provision-pod-base.sh` into an `os` and an `app` phase at an APP LAYER marker (one file, see D1); move the pod-agent native deps into the OS part. Verify: running both in order on a fresh VM gives the same `/etc/podway/toolchain.manifest` as today (diff it).
- [x] 2.2 `build-image.sh`: compute the OS key, launch from `pod-base-os-<key12>` when it exists, else build and publish it first; keep the 2 newest OS images. Verify: a second build with no OS change logs "using cached OS layer" and does not run apt.
- [ ] 2.3 App layer: run `apt-get update && apt-get upgrade` when the OS image is older than 7 days. Verify with a faked image date.
- [x] 2.4 `make-payload.sh`: cache the Docker extract by a hash of the Dockerfile and the template inputs; skip `docker build` on a hit. Verify: a pod-agent-only build logs "payload cache hit" and the payload's env templates match the previous build.
- [ ] 2.5 `record-image.sh`: record the OS layer key and the bundle version. Verify in the admin image history.
- [x] 2.6 Golden-path gate runs unchanged on the new build. Verify: one full `build-and-record.sh` run, timed, on a quiet box; target about 10 minutes.
- [x] 2.7 Update `docs/runbooks/shipping.md` with the two layers and the weekly OS rebuild.
- [ ] 2.8 Weekly OS rebuild: a box systemd timer `podbay-os-rebuild.timer` (recommended; owner to confirm the location) that rebuilds the OS layer when its key changed or it is 7 days old. Verify: `systemctl list-timers` on the box shows it, and a forced run logs the rebuild.

## 3. CI runs only what changed (D7)

- [x] 3.1 `changes` job: add `packages` (pnpm `...[origin/<base>]` filter, or `all` for root-config changes), `web`, and `e2e_scope` (`none`/`landing`/`full`) outputs. Verify with a unit script over sample file lists.
- [ ] 3.2 `build-test`: run package tests with the filter; run web typecheck and unit tests only when `web` is true; print the reason when nothing runs. Verify: a pod-agent-only PR runs only pod-agent and its dependents.
- [ ] 3.3 Landing scope runs the landing specs by file name (`blog business- landing-`, 21 tests; passed alone locally 2026-11-02) on one shard. Verify: a landing-only PR runs only those specs; prove a dashboard change still runs the full suite.
- [ ] 3.4 Run the full package tests and full e2e on `main` after a merge whose PR ran a subset; record a red result in the owner's queue. Verify: merge a landing-only PR and see the full run start.

## 4. App bundle (D3, D4, D6)

Built on `feat/app-bundles` (PR #579, draft), 2026-11-02, in 5 phases; every box below stays open until
its own verification (most need a test pod, an image build, or the owner's UI review):
A format + `build-bundle.sh` + in-pod `podway-bundle-apply`; B `app_bundles` + `/api/admin/bundles` +
`record-bundle.sh` + `/healthz bundleId` + `pods.bundle_id`; C `IncusProvider.applyBundle` (box LAN
download, sums over Incus, wait + rollback), LocalProvider `unsupported`, `PodService.applyPodBundle`;
D images born on releases + record their bundle; E night auto-apply (gated by `PODWAY_BUNDLE_BASE_URL`)
+ `bundle-gate.sh`. NOT built: the cockpit `image · app` line and the Update dialog's image-vs-bundle
choice (4.6: show the owner first), the box file server install, task 5.6.

Real test, 2026-11-02 (owner-approved; scratch pod from an UNPROMOTED image 4515e8586df5, pod-base untouched,
all test artifacts deleted): image build 10 min 3 s (cached OS layer, payload cache hit); scratch boot to
/healthz 82 s, born on its image bundle; bundle build with real CLIs 77 s (497 MB); applyBundle 16.2 s
including the download, app on :3000 0 failed probes (0.2 s probe), /healthz new id, claude 2.1.316 +
codex 0.166.0 from the bundle parts; bad bundle (pod-agent exits) rolled back at 61.3 s (60 s wait), app 0
failed probes, pod-agent healthy 3.3 s later; bundle-gate.sh PASS in 77 s. Two bugs found and fixed
(CLI inheritance, rollback memory). podbay-bundles.service is installed on the box (pod bridge only).

Finish pass, 2026-11-02: task 5.6 done (image CLIs come from its bundle; npm-global has only pnpm +
openspec; toolchain manifest [bundle]); Codex standalone seeded from the bundle, binary runs, the RC daemon
spawns and stops at the expected "connection is errored" (no ChatGPT login on a scratch pod — a real
pairing still needs a signed-in pod); the gateway's real HTTPS IncusApi + /healthz path applied a
core-only bundle in 5.6 s with 0 parts pushed and 0 app downtime (scratch client cert, removed after);
fixes: free-space rule sized to the install, fstrim before publish. Still open: 4.2 record-bundle.sh
against prod (a prod DB write — at ship), 4.3 the gateway storing bundleId from /healthz (unit-tested;
the night run and the Update click store it), 4.5 as e2e on the fake provider (covered by unit tests),
5.2 rollback across DIFFERENT CLI versions, 5.5 one real canary run.
Final build (no promote, load < 10 at every heavy step): 16 min 59 s, incl. a new OS layer (the trim lives in
the shared cleanup above the APP LAYER marker, so the OS key changed — the ship build rebuilds it once).
Image 2571 MiB vs pod-base 3609 MiB (-29 %, from the trim); a fresh pod has 2.9 GB free of 9.6 GB (pod-base
today: 3.0 GB — the CLIs moved into the bundle, same bytes); boots in 68 s on bundle cf1f1226f9ba6dfa;
bundle-gate.sh PASS in 60 s. Every test image, OS layer and scratch pod deleted after.

- [x] 4.1 One image (pod-base) that lays the app files out as `/usr/local/lib/podway/releases/<version>/` with a `current` symlink and `/usr/local/bin` symlinks into it, plus a `VERSION` file. Verify on a test pod: the pod boots and reports its version.
- [ ] 4.2 `build-bundle.sh` + `record-bundle.sh` + the admin API and DB table for bundles (backward-compatible migration, both editions). Verify: a recorded bundle shows in admin history and is current.
- [ ] 4.3 pod-agent reports its bundle version on the control link; the gateway stores `pods.bundle_version`. Verify on a test pod.
- [x] 4.4 `IncusProvider.applyBundle`: push, SHA-256 check, unpack, atomic switch, `podway-refresh`, restart, 60-second wait, switch back on failure. `LocalProvider.applyBundle` returns unsupported. Verify on `test:2`: a good bundle applies without a VM recreate; a broken bundle switches back.
- [ ] 4.5 "Update available" and the Update action choose image vs bundle; a new bundle auto-applies to idle pods through the existing auto-update path; `auto_update = off` and held pods wait for a click. Verify with e2e on the fake provider (image-only, bundle-only, both, held, auto-update off).
- [x] 4.6 Cockpit shows `image <v> · app <v>`; the update dialog names the update kind and its summary. Show the owner the UI before applying.
- [x] 4.7 Self-host spec text: bundle updates are cloud-only for now.

## 5. Agent CLIs in the bundle (D3a)

- [x] 5.1 `build-bundle.sh` vendors pinned Claude Code and Codex (linux-x64 only) and `codex-standalone` into content-addressed CLI parts. Verify: the parts run `--version` from the staging dir with no network.
- [ ] 5.2 Pod layout: `/usr/local/lib/podway/cli/<name>-<version>/`, release symlinks, `/usr/local/bin/{claude,codex}` → `current`. Verify on a test pod: switching `current` back restores the previous CLI versions.
- [x] 5.3 `applyBundle` pushes only the CLI parts the pod lacks, checks free space (needs ~3x the pushed part archives + 200 MB; a flat 2 GB refused a core-only bundle on a real pod), and removes unreferenced parts after a good switch. Verify: a pod-agent-only bundle pushes a few MB; a CLI bump pushes the new parts only.
- [x] 5.4 Golden-path gate on the bundle: scratch pod from the current `pod-base`, apply the candidate with `applyBundle`, run `golden-path-probe.mjs`; record only on pass. Verify: a bundle with a broken CLI pin is refused.
- [ ] 5.5 The CLI-drift canary builds and gates a bundle with `@latest` pins instead of an image. Verify: one canary run ends with a gated, staged bundle.
- [x] 5.6 Remove the CLIs from the image's npm-global install once bundles ship, so they are not stored twice. Verify: the toolchain manifest no longer lists them under npm-global, and `claude`/`codex` still resolve via the bundle.

## 7. Hotfix lane (D9)

- [x] 7.1 `scripts/ci/affected.mjs`: `--hotfix` gives `e2e_scope=hotfix` and `hotfix_specs` from the `AREAS` map (+ changed specs, else `FLOOR`); never on push/nightly. Verify: the self-test fails with a broken area rule and with a missing spec name.
- [x] 7.2 `ci.yml`: `labeled`/`unlabeled` types; the `hotfix` label passes `--hotfix`; one shard runs only `hotfix_specs`; `e2e-gate` prints what ran.
- [x] 7.3 Push to main that merged a `hotfix` PR runs the full e2e (merged PR's labels via the API).
- [x] 7.4 `main-red` job: a failed push/nightly run on main opens or comments on one "main is red" issue.
- [x] 7.5 Verify on a real PR: a `hotfix` label on a small change runs only the mapped specs, on one shard; record the time. Done 2026-11-03 on proof PR #585 (comment-only change in the custom-domain wizard): ran access, custom-domains-ux, dashboard, onboarding on one shard: 34 passed / 4 skipped in 3.4 min, e2e job 5.9 min. The first proof run (area specs only) ran 0 real tests, all skipped, which is why FLOOR now always runs.
- [ ] 7.6 Verify after the first hotfix merge: main runs the full e2e, and a red main opens the issue.

## 8. Faster browser suite (D10)

- [x] 8.1 Measure per-test durations from 3 green full runs; list the 15 slowest and why.
- [x] 8.2 e2e dev server on Turbopack. Verify: the 3-spec sample 390 s → 236 s, all green; then both full shards green. Local full run 2026-11-03 (with 8.3 + 8.4): shard 1 16.6 → 9.0 min, shard 2 19.6 → 15.1 min, all green (the old code had 4 flaky retries).
- [x] 8.3 Commute film timing test on Playwright's fake clock. Verify: ~78 s → ~19 s; fails when captions are too short.
- [x] 8.4 VISUAL capture tests (no assertions) skip on PRs; main + nightly still run them.
- [ ] 8.5 Re-measure both shards in CI after merge and record the times here.

## 6. Follow-ups (separate changes)

- [ ] 6.1 Keep agent sessions across a pod-agent restart (tmux in its own systemd scope) — D5 option B.
- [ ] 6.2 Self-host bundle delivery with a minisign signature from the public mirror.
