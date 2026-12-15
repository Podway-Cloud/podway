## Context

Facts from the code (2026-11-02):

- `scripts/incus/build-and-record.sh` runs `make-payload.sh --local-build` and `build-image.sh` on the
  box, then the golden-path gate, then `record-image.sh`.
- `make-payload.sh` runs a full `docker build` of `packages/provider/pod-base/Dockerfile`. It uses the
  image only to copy files out: `/opt/env-templates` (prebuilt Next apps), `/opt/podway/codex-standalone`,
  the hooks, `runtime-rules.md`, `podway-init`, `podway-egress`. It compiles the pod-agent bundle from
  the repo. The payload is about 413 MB, mostly env templates.
- `build-image.sh` launches `images:ubuntu/24.04` as a fresh VM and runs `provision-pod-base.sh`. That
  script installs, in order: apt base packages, PGDG Postgres extensions, Node 24, gh, Docker, Playwright
  1.61.0 with Chromium and WebKit, Chrome + Xvfb + x11vnc + fonts, the agent CLIs (npm -g, pinned), the
  `dev` user, then the payload, the pod-agent native deps (node-pty, ws), systemd units, swap, sysctl,
  the toolchain manifest, and a cleanup. Then `incus publish --compression none`.
- A pod Update (`IncusProvider.updateImage`) parks the old VM as `<id>-prev`, creates a new VM from the
  `pod-base` alias, re-attaches the `/home/dev` volume, and puts the old VM back on any failure.
- Live config refresh already exists: `refreshConfig` pushes files into a running pod with the Incus
  file API and runs `podway-refresh`, with no recreate and no agent restart (both providers).
- "Update available" compares a pod's `image_digest` with `PODWAY_INCUS_IMAGE_DIGEST` (web).
- The agent sessions run in a tmux server that pod-agent starts. The unit has no `KillMode`, so
  `systemctl restart podway-agent` kills tmux and the agents with it.
- CI (`.github/workflows/ci.yml`) already has: a `changes` job (`code`, `e2e` outputs), per-branch
  `cancel-in-progress` on PRs, e2e skipped for docs/spec/unit-test-only changes, a nightly full e2e,
  and `e2e-gate` as the required check for the matrix. `build-test` runs every package's tests serially,
  typecheck, web unit tests and coverage. e2e shards run one at a time (`max-parallel: 1` plus a
  box-wide `flock`), because the box also runs customer pods.

## Goals / Non-Goals

**Goals:**
- A pod-agent-only fix reaches a test pod in under 10 minutes after merge.
- An image build that does not change the OS layer takes about 10 minutes.
- A PR that touches only the landing page or only one package gets a verdict in under 20 minutes.
- Green still means validated. A skipped check says why, and `main` still gets a full run.

**Non-Goals:**
- More runners or new hardware.
- App bundles for self-host pods in the first release.
- Live code reload inside a running pod-agent (hot module swap).

## Decisions

### D1 — Two-layer image: `pod-base-os` + app layer

Split `provision-pod-base.sh` into two PHASES of the same file, at an `# ==== APP LAYER ====` marker
(as built: one file, not two, so the tests, `check-cli-pins.sh` and `app-smoke.sh` that read it by name
keep working):

- `provision-pod-base.sh os`: apt, PGDG, Node, gh, Docker, Playwright, Chrome/Xvfb/fonts, the `dev` user,
  the pod-agent native deps (node-pty, ws, installed into the pod-agent dir before main.js arrives),
  systemd units, swap, sysctl.
- `provision-pod-base.sh app`: agent CLIs (npm -g, pinned, until D3a moves them into the bundle), payload,
  toolchain manifest, cleanup. No argument runs both (the old single pass).

The OS layer key is a SHA-256 of the file text above the marker plus `NODE_MAJOR` (the OS phase reads no
other file; everything it writes is inline). `build-image.sh` looks for a local Incus image with alias `pod-base-os-<key12>`.
If it exists, it launches the builder from it. If not, it builds it first (fresh Ubuntu + the OS phase
+ `incus publish --compression none`), then continues. It keeps the 2 newest OS images.

The agent CLIs are not in the OS layer, because the weekly CLI-drift canary bumps them and they must
not force an OS rebuild. Until D3a ships they install in the app layer; after it they come from the
bundle the image carries.

`apt-get update` + `apt-get upgrade` run in the app layer only when the OS image is older than 7 days.
Without it, security fixes would wait for the next OS rebuild. A weekly scheduled OS rebuild (box-side
`podway schedule`-style timer, or the nightly CI) keeps the OS image fresh.

Alternatives considered:
- Incus `--snapshot` of the builder VM: same result, but snapshots are tied to one instance and are
  easy to delete by accident; a published image with an alias is the existing pattern.
- Docker-layer cache only: does not help, because the slow part is `provision-pod-base.sh` in the VM,
  not the Docker build.
- Copy the Docker image root fs into Incus: removes the double install, but the Incus image needs
  systemd, Docker-in-VM and the volume mount, which the OCI image deliberately lacks. Too large a change.

Estimate: 1–2 days. Expected build: about 10 minutes (launch + app layer + publish + gate), from about 30.

### D2 — Skip the Docker build when its inputs did not change

`make-payload.sh` hashes the Dockerfile plus `environments/**/app` and the template sources it
copies. When the hash matches the last build, it reuses the cached extract (`/opt/env-templates`,
`codex-standalone`, `podway-egress`) from `~/.cache/podway-payload/<hash>/` on the box (outside the repo dir, which build-and-record.sh rsyncs with `--delete`), and only
compiles the pod-agent bundle and copies the repo scripts. The Docker build still runs for the
self-host image publish, which is a separate path.

Estimate: half a day. Saves the Docker build and export (several minutes) on most builds.

### D3 — App bundle: boundary

The app bundle holds files that change often and need no OS change:

- `/usr/local/lib/podway/pod-agent/main.js` (the esbuild bundle)
- `/usr/local/bin/{podway,podway-doctor,podway-refresh,podway-agent-restart,podway-init,refresh-common.sh}`
- `/opt/podway/runtime-rules.md`, `/opt/podway/hooks/*`
- The agent CLIs: Claude Code and Codex, including `codex-standalone` (owner decision 2026-11-02, see D3a).

Not in the bundle (image only): OS packages, Chrome, Playwright, Node, Docker, systemd units,
`podway-egress`, the pod-agent native deps (node-pty is built against the image's Node), and
`/opt/env-templates` (about 400 MB, read only at pod creation).

### D3a — The agent CLIs ride the bundle (owner decision 2026-11-02)

Goal: the weekly CLI-drift canary bump becomes a bundle build, not an image build.

- **Vendored at build time, not `npm -g` on the pod.** `build-bundle.sh` installs the pinned CLIs into
  a staging prefix with `npm install --prefix <stage>/cli/claude-code-<v> @anthropic-ai/claude-code@<v>`
  (and the same for `@openai/codex`), with `--os=linux --cpu=x64` so only the linux-x64 native package
  is fetched, and runs the codex standalone installer into `<stage>/cli/codex-standalone-<v>`. The pod
  never runs npm and needs no network during an update.
- **Content-addressed CLI parts.** Each CLI version is its own part, stored once on the pod at
  `/usr/local/lib/podway/cli/<name>-<version>/`. A release directory holds symlinks to the parts it
  uses. `/usr/local/bin/claude` and `/usr/local/bin/codex` point at `current/bin/…`, so switching the
  `current` symlink switches the CLIs too, and rollback switches them back.
- **Push only what the pod lacks.** The pod reports the CLI parts it has. `applyBundle` pushes the core
  tar.gz plus only the missing parts. A bundle that changes only pod-agent code pushes a few MB.
- **Garbage collection.** After a good switch, parts referenced by neither of the 2 kept releases are
  deleted.
- **Size impact.** Measured from npm on 2026-11-02: the linux-x64 Claude Code native package is about
  330 MB unpacked, the linux-x64 Codex package about 455 MB, plus `codex-standalone`. One CLI bump
  pushes roughly 250–300 MB compressed per pod and uses up to about 0.8 GB more of the root disk while
  both versions are kept. The root disk has about 4 GB free today, so: keep at most 2 versions of each
  CLI, check free space before the push (refuse with a clear message under 2 GB free), and remove the
  same CLIs from the image's npm-global install once bundles ship, so they are not stored twice.
  The box stores each part once (`/home/builder/podway/bundles/parts/`).
- **Bulk updates.** A CLI bump to many pods is many 250–300 MB pushes. The bulk queue runs with the
  existing concurrency limit; the update stays per pod and resumable.
- **Golden-path gate on the bundle.** `build-bundle.sh` launches a scratch pod from the current
  `pod-base` image, applies the candidate bundle with the real `applyBundle` path, and runs
  `golden-path-probe.mjs` (boot + real sign-in for both agents). The bundle becomes current only if it
  passes. The weekly canary does exactly this with `@latest` pins, so it exercises a bundle, not only
  an image. An image build also gates the bundle it carries (it boots with it).
- **What still needs an image:** a CLI that needs a new OS package or a newer Node than the image has.
  The bundle then sets `requires_image_min`.

A bundle is a tar.gz plus a manifest: version, SHA-256, git range, owner summary, and
`requires_image_min` (the oldest image version whose OS layer it works with, for example when a bundle
needs a new native dep). The build is `scripts/incus/build-bundle.sh`: compile, pack, run the pod-agent
unit tests against the bundle, record.

### D4 — App bundle: delivery and apply (cloud)

- **Recording.** `record-bundle.sh` posts the manifest to a new admin API, like `record-image.sh`. The
  bundle file is stored on the box (`/home/builder/podway/bundles/<sha>.tar.gz`). Exactly one bundle is
  current. Recording an image also records the bundle that image carries, so a fresh image never looks
  older than the current bundle.
- **Learning about it.** A pod row gets `bundle_version`. The pod-agent reports the version of the
  bundle it runs (from a `VERSION` file next to `main.js`) on its control link; the gateway stores it.
  "Update available" becomes: image behind the pin, OR bundle behind the current bundle (and the pod's
  image meets `requires_image_min`).
- **Applying.** The Update action picks the smallest step. Image behind → full image update (as today;
  the new image already carries a bundle). Only the bundle behind → `provider.applyBundle(id, bundle)`:
  1. The pod downloads the archives from the build box over the box LAN (`curl`), only the CLI parts it
     lacks. Changed during the build (2026-11-02): the gateway runs on Fly, so pushing 300 MB parts
     through the Incus file API would cross the internet twice. The trust stays the same: the SHA256SUMS
     go over the Incus API, the pod checks every archive against them, and the bundle's own apply script
     runs only after its core passed. Needs a read-only file server for `/home/builder/bundles` on the
     box's pod-bridge address (owner to approve) and `PODWAY_BUNDLE_BASE_URL` on the gateway.
  2. In the pod, as root: check the SHA-256, unpack to `/usr/local/lib/podway/releases/<version>/`,
     then switch a `current` symlink in one rename. Scripts in `/usr/local/bin` become symlinks into
     `current` on the first image that supports bundles.
  3. Run `podway-refresh` (rules, hooks), then restart pod-agent.
  4. Wait for the pod-agent control link to come back with the new version. If it does not come back
     in 60 s, switch `current` back to the previous release, restart, and report the update as failed.
- **Integrity.** Cloud delivery goes over the Incus API, which the control plane already trusts; the
  SHA-256 check guards against a partial or wrong push. A signature (minisign) is needed only when a pod
  fetches a bundle itself over the network, which is the self-host case (D6).
- **Rollback.** The pod keeps the 2 newest releases. Admin rollback = apply the previous bundle. A full
  image update always resets to the image's own bundle.
- **Hold and auto-update (owner decision 2026-11-02).** A new current bundle auto-applies to idle pods
  exactly like auto-update applies images today: the same idle check, the same bulk queue and
  concurrency. A pod with `auto_update = off` or on update hold does not get it automatically; it shows
  "update available" and waits for the owner's click.
- **Cockpit.** The pod's version line shows `image 0.8.75 · app 0.8.75.3`. The update dialog shows the
  bundle's owner summary and says "No restart of the pod; your agent restarts and resumes its
  conversation".

### D5 — Agent sessions across a pod-agent restart

Today a pod-agent restart kills tmux and the agents; the agent comes back with `--continue`, so the
conversation resumes, but any running tool call or background job is lost. Two options:

- **A (first release):** accept it. It is the same loss as a full image update today, only faster.
- **B (follow-up, image change):** run the tmux server in its own systemd scope (`systemd-run --scope`)
  or set `KillMode=process`, so a pod-agent restart keeps the sessions. pod-agent then re-attaches to
  the existing tmux server on start. This needs an image change once, and careful tests, because
  pod-agent currently assumes it owns tmux from boot.

Recommendation: A first, B as its own change.

### D6 — Editions

- **Cloud (Incus):** D1–D5.
- **Self-host (LocalProvider, Docker):** `applyBundle` returns an honest `unsupported` in the first
  release; the update dialog offers only the image update there. A later step can apply the same
  bundle with `docker cp` + restart, with the bundle fetched from the public mirror and checked with a
  minisign signature. The spec says this edition difference (edition-parity rule 5).

### D7 — CI: run only what a change can break

Extend the existing `changes` job with outputs computed from the diff against the base:

- `packages`: the pnpm filter `...[origin/<base>]` (changed packages and their dependents). `build-test`
  runs `pnpm --filter "...[origin/<base>]" test` instead of every package. A change to the lockfile,
  root `package.json`, `tsconfig*`, `pnpm-workspace.yaml` or `ci.yml` runs all packages.
- `web`: true when `apps/web/**` or any package web imports changed. Typecheck + web unit tests run
  only then.
- `e2e_scope`: `none` | `landing` | `full`. `landing` = only marketing pages, landing components, blog
  or docs content changed; it runs the landing specs, picked by file name (`blog`, `business-*`,
  `landing-*`: 21 tests, one shard, no pod flows). File names, not `@landing` tags: Playwright's
  positional filter already selects by file, so no spec needed editing.
- The rules live in `scripts/ci/affected.mjs` (workspace graph read from the package.json files, so no
  pnpm in the `changes` job) with a `--self-test` over sample file lists that runs first in CI. Any change to
  `packages/**`, the dashboard, auth, the gateway or the e2e helpers gives `full`.
- The required checks keep reporting: a job that has nothing to run passes with a step that prints the
  reason ("no package changed"). It never shows as skipped-and-silent.
- **Honesty.** A PR that ran a subset gets a full suite after merge: the push to `main` runs the full
  package tests (as today) and starts the full e2e once per merge, outside the PR's critical path. A red
  result there shows as a failed check on the `main` commit. Opening an item in the owner's queue is a
  follow-up (task 3.4).

Alternatives considered: Turborepo or Nx affected graphs. pnpm's `...[ref]` filter already gives the
dependency graph with no new tool.

Estimate: 1 day, plus tagging the landing specs.

### D8 — CI: less waiting

- `pull_request` types: `opened, synchronize, reopened, ready_for_review`, and every job has
  `if: !github.event.pull_request.draft`. A draft PR gets no CI. GTM opens its PRs as drafts by default
  and marks them ready when it wants a verdict (owner decision 2026-11-02; the owner tells GTM).
- Per-branch `cancel-in-progress` already exists and stays.
- The coverage step leaves `build-test` and runs in the nightly workflow only. PR #574's 4-minute cap is
  the stopgap until then.
- `build-test` limit 15 → 25 minutes. Its real duration is 13–14 minutes, so 15 gave no slack. With
  D7 most runs get much shorter.
- `playwright install --with-deps` runs only when the browser cache for the pinned version is missing.

Estimate: half a day.

### D9 — CI: a hotfix lane (owner decision 2026-11-03)

After D7/D8 a web or gateway PR still spends ~31 of ~35 CI minutes in the two e2e shards, which run one
after the other (parallel shards overloaded the production box). For a small fix that is the whole wait.

- A PR labelled `hotfix` runs typecheck, the affected packages' unit tests (D7, unchanged) and only the
  e2e spec files mapped to the changed area, on one shard. The map lives in `scripts/ci/affected.mjs`
  (`AREAS`): a changed path → spec files; a changed spec runs itself; and `FLOOR` (access, dashboard,
  onboarding) ALWAYS runs. The first real run showed why: a custom-domain hotfix mapped only to
  `custom-domains-ux`, whose tests all skip in CI (no edge env), so it ran zero browser tests. The self-test fails when a
  rule breaks and when the map names a spec file that does not exist.
- A root-config change (lockfile, workspace, tsconfig, CI files) ignores the label and runs the full
  suite: those changes can break anything.
- Adding or removing the label re-runs CI (`labeled`/`unlabeled` event types). Any label change re-runs;
  skipping other labels would post a skipped `e2e-gate` on the same commit, which branch protection reads
  as a pass. Drafts still get no CI.
- `e2e-gate` prints the specs that ran, so a green hotfix PR says how much it proved.
- On the push to main that merges a `hotfix` PR, the `changes` job looks up the merged PR's labels and
  runs the FULL e2e on main (a plain push to main still runs only what D7 says).
- A failed push or nightly run on main opens one GitHub issue "main is red" (label `main-red`), or
  comments on the open one, so the owner sees it. The issue is closed by hand when main is green again.
- Not chosen: a Telegram alert. The ops bot token lives in app secrets, not in GitHub Actions; an issue
  needs no new secret and the owner already gets GitHub notifications.

### D10 — CI: a faster browser suite (owner decision 2026-11-03)

Measured from 3 green full runs (2026-11-02/03): 194 tests, about 31 min of test time in total
(13–18 min per shard). Playwright runs with `workers: 1`, against `next dev`.

- **Turbopack dev server for e2e.** `next dev` compiles each route on its first request, and that compile
  is a large share of the suite. Three specs (landing-ab, admin-pages, cockpit; 32 tests) took 390 s with
  webpack and 236 s with `next dev --turbopack`, all green. A production build is not an option: the
  dev-harness pages the suite uses return nothing in production.
- **The Commute film timing test runs on a fake clock.** The film schedules every step with
  `requestAnimationFrame` + `performance.now`, which Playwright's clock drives, so the same timing rules
  are checked in ~19 s instead of ~78 s. Proved: with captions made too short, the test fails.
- **VISUAL capture tests skip on PRs.** Five tests take screenshots for a human and assert nothing
  (`no-expect-ok`). They cost ~119 s per run. They still run on main and nightly, where a crash in those
  flows is still caught. The VISUAL tests that do assert keep running on PRs.
- Kept as they are: the sampling tests (they measure over real time on purpose, e.g. the page must not
  move while the demo types for 30 s) and the pod-launching tests (each needs a clean pod).

## Risks / Trade-offs

- **OS layer goes stale** (missed security updates) → the 7-day upgrade rule and a weekly OS rebuild.
- **OS layer and app layer drift** (an app change needs a new OS package) → the OS key includes
  everything the OS phase reads; a bundle declares `requires_image_min`; the golden-path gate runs
  on every built image.
- **Two update paths** to keep correct → the image always carries a bundle; tests cover image-only,
  bundle-only and both; the update dialog names which one runs.
- **A bad bundle on an owner pod** → automatic switch-back when pod-agent does not report the new
  version in 60 s; test pods (`test:*`) first, as for images.
- **Affected-only tests miss a break** in a package the filter thought was unrelated → full run on
  `main` after merge, nightly full e2e, and root-config changes run everything.
- **Draft-only CI** lets a draft collect red commits unseen → acceptable; it cannot merge while draft.

## Phased rollout

1. D8 (half a day) and the `build-test` limit. Immediate relief.
2. D1 + D2 (2 days). Image builds about 10 minutes.
3. D7 (1–2 days). PR verdicts in under 20 minutes for small changes.
4. D3 + D4 + D6 (4–6 days). One image that supports bundles, then bundle updates on test pods, then
   owner pods.
5. D3a (2–3 days). CLIs move into the bundle; the canary builds and gates a bundle; the image stops
   installing the CLIs.
6. D5 option B as its own change, if session loss on app updates matters in practice.

## Decisions from the owner (2026-11-02)

- Bundle updates auto-apply to idle pods exactly like auto-update; pods with auto-update off or on
  hold wait for a click (D4).
- The Claude Code and Codex CLIs ride the bundle, vendored at build time (D3a).
- GTM opens PRs as drafts by default (D8).

## Open Questions

- **Where the weekly OS rebuild runs.** Recommendation: a box systemd timer
  (`podbay-os-rebuild.timer`, next to `podbay-backup.timer`), at a quiet hour, that builds the OS
  layer only when its key or its 7-day age says so, then runs the golden-path gate on a test build. The
  nightly CI is the alternative, but it competes with e2e for the same 2 runners.
