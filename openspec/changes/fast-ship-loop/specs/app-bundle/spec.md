## Purpose

The versioned app bundle: the pod's often-changing app files (pod-agent bundle, podway CLI scripts,
init and refresh scripts, runtime rules, hooks), how it is built, recorded, delivered to a running pod
and rolled back, so a fix reaches pods without a new image.

## ADDED Requirements

### Requirement: An app bundle holds only files that need no OS change
An app bundle SHALL contain only: the pod-agent `main.js` bundle, the `podway`, `podway-doctor`,
`podway-refresh`, `podway-agent-restart`, `podway-init` and `refresh-common.sh` scripts, the runtime
rules, the agent hooks, and the Claude Code and Codex CLIs (including `codex-standalone`). OS packages,
browsers, Node, Docker, systemd units, native Node modules and env templates SHALL stay in the image.

#### Scenario: A fix needs a new OS package
- **WHEN** a change needs a package that the image does not have
- **THEN** it ships in a new image, and the bundle declares that image as its `requires_image_min`

### Requirement: A bundle is recorded with a version and a digest
A bundle SHALL be identified by a content ID: a hash of the release's files, written into the release as
`VERSION`, so the same code always gets the same ID and its archive is byte-for-byte reproducible. Every
bundle SHALL be recorded with that ID, a version label, the SHA-256 of each archive, the git range it
covers, an owner summary and `requires_image_min`. Exactly one bundle SHALL be current. Recording an image SHALL also
record the bundle that image carries.

#### Scenario: A bundle is built
- **WHEN** `build-bundle.sh` finishes and its tests pass
- **THEN** the bundle is recorded and becomes current

### Requirement: A pod reports the bundle it runs
The pod-agent SHALL report the ID of the bundle it runs on `/healthz` (`bundleId`, read from the current
release's `VERSION`; null on an image without bundles), and the control plane SHALL store it on the pod.

#### Scenario: A pod restarts on a new bundle
- **WHEN** pod-agent starts from bundle 0.8.75.3
- **THEN** the pod's stored bundle version becomes 0.8.75.3

### Requirement: A bundle update applies in place and switches back on failure
A bundle update SHALL check the bundle's SHA-256, unpack it next to the running release, switch to it in
one atomic step, run `podway-refresh`, and restart pod-agent, without recreating the pod. If pod-agent
does not report the new version within 60 seconds, the update SHALL switch back to the previous release,
restart pod-agent, and report the update as failed.

A pod on an image from before bundles has real files at the stable paths. Its first bundle install SHALL
first save those files as the release `image`, so that first switch can also be rolled back. The in-pod
half is `podway-bundle-apply` (`parts`, `install`, `rollback`, `gc`, `status`), shipped in both the image
and every bundle.

A bundle that brings no CLI of a kind SHALL keep the CLI the pod runs now (the new release inherits the
current release's CLI links). A rollback SHALL leave `previous` as it was before the rejected install and
delete the rejected release, so a later rollback never returns to it.

#### Scenario: A rejected bundle after a rollback
- **WHEN** a bundle is rejected and the pod switches back
- **THEN** the rejected release is deleted and `previous` still names the release from before it

#### Scenario: The first bundle on an older image
- **WHEN** a bundle is applied to a pod whose image has no releases yet
- **THEN** the image's own files become the release `image`, and a rollback returns to them

#### Scenario: A good bundle
- **WHEN** an owner updates a pod whose image is current and whose bundle is behind
- **THEN** the pod keeps its VM and volume, pod-agent restarts on the new bundle, and the agent resumes
  its conversation

#### Scenario: A bad bundle
- **WHEN** pod-agent does not come back on the new bundle within 60 seconds
- **THEN** the pod runs the previous bundle again and the owner sees that the update failed

### Requirement: Bundle updates auto-apply to idle pods like auto-update
A new current bundle SHALL be applied automatically to idle pods through the same idle check, bulk queue
and concurrency as auto-update applies images. A pod with `auto_update` off or on update hold SHALL NOT
get it automatically; it SHALL show the update as available and wait for the owner's click.

#### Scenario: An idle pod with auto-update on
- **WHEN** a bundle becomes current and a pod with auto-update on is idle
- **THEN** the bundle is applied to it without a click

#### Scenario: A held pod
- **WHEN** a pod's updates are on hold
- **THEN** no bundle update is applied to it until the owner clicks Update

### Requirement: The agent CLIs are vendored into the bundle at build time
The bundle build SHALL install the pinned Claude Code and Codex CLIs (linux-x64 only) into
content-addressed parts. A pod SHALL NOT run npm or need network to apply a bundle. Each CLI version SHALL
be stored once on the pod; `claude` and `codex` on the PATH SHALL resolve through the current release, so
switching or rolling back the release switches the CLIs with it. An update SHALL push only the CLI parts
the pod lacks, SHALL refuse with a clear message when the root disk has less than 2 GB free, and SHALL
remove CLI parts that no kept release uses.

The image SHALL NOT npm-install the agent CLIs (task 5.6): it carries its own app bundle WITH the CLIs,
so a fresh pod has `claude` and `codex` on PATH from that bundle and the CLIs are stored once. The image
build SHALL fail when either is missing after the bundle install. The CLI pins stay in the Dockerfile,
which `build-bundle.sh` and `check-cli-pins.sh` read. The CLI-drift canary SHALL build a bundle with the
candidate CLIs and run the bundle gate on `pod-base`, keeping its `CANARY_RESULT` trailer.

#### Scenario: A pod-agent-only bundle
- **WHEN** a bundle changes pod-agent code but no CLI pin
- **THEN** the update pushes no CLI part

#### Scenario: Rollback after a CLI bump
- **WHEN** a bundle with new CLI pins fails and the pod switches back
- **THEN** `claude --version` and `codex --version` report the previous versions

### Requirement: Every bundle passes the golden path before it becomes current
A bundle SHALL become current only after a scratch pod, launched from the current `pod-base` image, has the
bundle applied through the real apply path and passes the boot and real sign-in golden path for both
agents. The weekly CLI-drift canary SHALL build and gate a bundle with the latest CLI versions.

#### Scenario: A broken CLI pin
- **WHEN** a candidate bundle's Claude Code version fails the sign-in golden path
- **THEN** the bundle is not recorded as current and no pod receives it

### Requirement: Self-host pods keep image updates only, for now
On the self-host edition, applying a bundle SHALL return an honest unsupported result, and the update
offer SHALL offer only the image update.

#### Scenario: A self-host owner updates
- **WHEN** a self-host pod's bundle is behind but its image is current
- **THEN** the cockpit does not offer a bundle update
