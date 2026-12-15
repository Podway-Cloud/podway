## Why

A small fix takes hours to reach a pod. Two steps cause most of the wait.

- **The pod-base image build takes about 30 minutes.** Every build starts a fresh Ubuntu VM (4 vCPU,
  8 GiB) and installs everything again: apt packages, Postgres extensions, Node, Docker, Chrome,
  Playwright with Chromium and WebKit, and fonts. This happens even when only pod-agent code changed.
  The Docker build also runs on every build, only to package files (its export alone took 88 s on
  2026-11-02).
- **CI on a PR takes 40–55 minutes of work and 2–3.5 hours of wall clock.** Measured on 4 green runs
  on 2026-11-02: `build-test` 13–14 min (its limit is 15 min), e2e shard 1 17–32 min, e2e shard 2
  18–36 min. The two shards run one after the other (`max-parallel: 1` and a box-wide `flock`). The
  rest of the wall clock is waiting for one of the 2 self-hosted runners, and re-runs.
- **`build-test` failed 4 times on 2026-11-02** with no code fault. The non-gating coverage step pushed
  the job past its 15-minute limit, and `continue-on-error` cannot catch a job timeout. PR #574 caps
  that step at 4 minutes.

The owner needs quick fixes to reach pods in minutes, not hours, without more expensive hardware.

## What Changes

1. **Two-layer pod-base image.** A cached OS-layer image (`pod-base-os`) holds the slow, rarely
   changing part. It is rebuilt only when a hash of its inputs changes. A normal build starts from it
   and applies only the app layer. The boot + sign-in gate and the image record stay as they are.
2. **App updates without an image.** The pod's app files (pod-agent bundle, `podway` CLI scripts,
   init and refresh scripts, runtime rules, hooks) ship as a versioned, digest-pinned app bundle. An
   Update applies a newer bundle in place, without a new root file system. The Claude Code and Codex
   CLIs ride the bundle too, vendored at build time, so the weekly CLI bump needs no image. Idle pods
   get a new bundle automatically, like auto-update today. A full image is still needed for OS
   packages, Chrome, Node, Docker and systemd units.
3. **CI runs only what a change can break.** Package tests run for changed packages and their
   dependents. The browser suite runs only the specs that a change can affect. A full run still
   happens on `main` after a merge that ran a subset.
4. **Less waiting in CI.** No CI on pushes to a draft PR; it runs when the PR is ready. Coverage moves
   to the nightly run. `build-test` gets a limit that fits its real duration.

## Capabilities

### New Capabilities
- `ci-pipeline`: what CI runs for a change, when it runs, and what a green result proves.
- `app-bundle`: the versioned app bundle, how it is built, recorded, delivered to a pod and rolled back.

### Modified Capabilities
- `agent-cli-golden-path`: the gate also runs on a build made from the cached OS layer, and on the
  OS layer's first use.
- `image-manifest`: a recorded image names the OS layer it was built on and the app bundle it carries.
- `sandbox-provider`: a provider can apply an app bundle in place, or refuse it honestly.
- `dashboard`: "update available" and the update dialog cover an app-only update.

## Non-goals

- No new hardware, no new runners, no hosted CI for the private repo.
- No change to how secrets reach a pod, and no change to the agent CLIs' sign-in.
- No app-bundle path for self-host (OSS) pods in the first release. Self-host keeps image updates.
- No push of app bundles to pods with auto-update off or on hold. Those wait for the owner's click.

## ToS-sensitive surface

- The agent CLIs (`claude`, `codex`) move from the image into the app bundle. They are the same
  official release artifacts, at pinned versions, unmodified; only where they are installed changes.
  Every bundle passes the real sign-in golden path before it becomes current, so a CLI pin still
  never reaches a pod untested. This change does not touch how a CLI is invoked or how a subscription
  signs in.
