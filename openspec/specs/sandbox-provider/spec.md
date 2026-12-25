# sandbox-provider Specification

## Purpose

The sandbox-provider layer defines the provider-agnostic `SandboxProvider` interface that abstracts a pod's whole lifecycle behind Podway domain types, so the control plane never touches cloud-specific APIs. Incus (KVM virtual machines on our self-hosted box) is the primary, live implementation; Fly Machines is the failover/edge implementation. Both conform to the same interface, so the control plane cannot tell them apart.

## Requirements

### Requirement: Support diagnoses a pod without a shell on it

The platform SHALL provide a bounded diagnostic collection that an operator can run on any pod, and
SHALL NOT provide an operator terminal into a pod they do not own.

A shell is unbounded and unauditable in CONTENT. A pod holds the owner's source, their forge token
and git credential helper, the secret values in their environment, and their agent's session
transcripts — the most private material on the machine. The platform can record that an operator
opened a terminal; it can never record what they read.

The collection SHALL describe the MACHINE — disk by directory, free space, listening ports, process
NAMES, service state, package-manager state, the platform's own setup log, and zero-byte files. It
SHALL NOT include file contents, environment values, the user's application logs, agent session
transcripts, or anything under the work directory beyond names and sizes.

Process command lines SHALL be excluded specifically: an argument can carry a credential, and a
diagnostic bundle that leaks a secret is worse than the outage it was collecting. Collected text
SHALL additionally be scrubbed of credential-shaped values.

Every section SHALL be named and shown in full — an unlabelled dump is indistinguishable from a
shell, and the case for this over a shell rests on a reader seeing exactly what was taken.

Collection SHALL be recorded as an admin action, so the owner learns that support looked.

#### Scenario: Operator investigates novel breakage

- **WHEN** doctor has no finding for a broken pod
- **THEN** the operator SHALL be able to collect named diagnostics, and SHALL NOT be offered a terminal

#### Scenario: A credential appears in collected text

- **WHEN** a collected section contains a credential-shaped value
- **THEN** it SHALL be redacted before the report is returned

### Requirement: Maintenance stops SHALL NOT power-cut a pod

Any provider operation that stops a RUNNING pod while its volume survives — update, resize — SHALL
flush the guest filesystem and request an orderly shutdown before stopping it. A forced stop is only
permitted as a fallback after the orderly stop fails, and when the volume is being deleted anyway.

For a virtual machine, a forced stop is a power cut. The guest never flushes, and a delayed-allocation
filesystem then keeps the METADATA of recently written files while losing their contents: files return
with the right name, the right timestamp, and zero bytes. An owner's pod came back from an update with
20 of 23 `node_modules/.bin` shims zeroed minutes after a package install (2026-07-29). Files
surviving an update is the platform's central promise, so this path may not cut power while data is
unflushed.

#### Scenario: Updating a healthy pod

- **WHEN** a running pod is updated or resized
- **THEN** the guest SHALL be flushed and stopped in an orderly way, and SHALL NOT be forced

#### Scenario: A guest that will not shut down

- **WHEN** the orderly stop fails
- **THEN** the pod SHALL be forced to stop, after the flush has already run

#### Scenario: Deleting a pod

- **WHEN** the pod and its volume are being deleted
- **THEN** a forced stop is permitted, as no data remains to flush

### Requirement: Provider-agnostic pod lifecycle interface

The system SHALL define a `SandboxProvider` interface that abstracts pod lifecycle independent
of the underlying cloud. It SHALL expose at least: `createPod`, `getPod`, `listPods`, `exec`,
`sleep`, `wake`, `setKeepAwake`, `resize`, `snapshot`, `destroy`, `endpoint`, and `updateImage`.
All infrastructure specifics SHALL live behind implementations of this interface.

#### Scenario: Interface is provider-neutral

- **WHEN** a consumer imports `SandboxProvider`
- **THEN** its method signatures SHALL reference only Podway domain types (`ResolvedPod`,
  `PodInfo`, `PodResources`, ids) and SHALL NOT expose Incus- or Docker-specific types

#### Scenario: Incus implementation is the primary conformer

- **WHEN** `IncusProvider` is instantiated
- **THEN** it SHALL satisfy the `SandboxProvider` interface with every method implemented, and
  it SHALL be the primary/live implementation (pods as Incus KVM virtual machines on the box)

#### Scenario: The self-host implementation conforms

- **WHEN** `LocalProvider` is instantiated
- **THEN** it SHALL satisfy the same `SandboxProvider` interface with every method implemented,
  serving self-host installs (pods as Docker containers)

#### Scenario: There is no Fly provider

- **WHEN** cloud wiring selects a provider
- **THEN** only `IncusProvider` SHALL be offered. `FlyProvider` was REMOVED on 2026-09-04: its Fly
  app and registry no longer exist, and no pod had been `provider=fly` since the Incus pivot, so the
  code could only have failed at runtime if selected
- **AND** wiring SHALL fail loudly when the configured provider is unavailable, rather than falling
  back to a provider that cannot provision

### Requirement: Provision a pod from a ResolvedPod

`createPod` SHALL accept a `CreatePodInput` (carrying a `ResolvedPod` from `@podway/shared`) plus
an owner reference and SHALL provision one isolated compute instance with one persistent home
volume. It SHALL be idempotent by pod id: creating with an existing pod id SHALL adopt and return
the existing pod rather than duplicating infrastructure.

#### Scenario: Fresh provision

- **WHEN** `createPod` runs for a new pod id with a valid `ResolvedPod`
- **THEN** exactly one compute instance (named by / tagged with the pod id) and one home volume
  SHALL be created, and a `PodInfo` with status SHALL be returned

#### Scenario: Idempotent re-create

- **WHEN** `createPod` runs again with an already-provisioned pod id
- **THEN** no additional instance or volume SHALL be created, the existing instance SHALL be
  adopted (by its unique id, not an eventually-consistent list scan), and the existing pod SHALL
  be returned

### Requirement: Isolation between pods

Each pod SHALL have its own compute instance and its own home volume. No two pods SHALL share a
filesystem. Pods SHALL NOT be able to reach each other over the network: a pod MUST NOT open a
connection to another pod's address on the shared pod bridge, so one tenant cannot reach another
tenant's unauthenticated pod-agent (the "network is the boundary" trust model holds only if that
boundary is enforced). The gateway→pod control path, pod→host DNS/DHCP, and pod→internet egress
SHALL remain unaffected.

The Incus host enforces this at L2, because pods share one bridged `/24` and `br_netfilter` is not
loaded — so pod↔pod traffic is pure L2 bridging and never traverses the ip `FORWARD` chain (an
iptables/ufw FORWARD rule is a no-op). Isolation is an nftables **bridge**-family chain
(`hook forward`) that drops intra-subnet forwards on the pod bridge; it is installed durably by
`bootstrap-box.sh` as the `podway-isolation` systemd unit and applies to all current and future
pods (matched by subnet, not per-instance).

#### Scenario: Distinct filesystems

- **WHEN** two pods are provisioned
- **THEN** each SHALL have a distinct home volume, and neither SHALL be able to read the other's
  filesystem

#### Scenario: A tenant cannot reach another tenant's pod over the network

- **WHEN** a pod attempts to open a connection to another pod's address (e.g. its pod-agent port)
  on the shared pod bridge
- **THEN** the host SHALL drop the traffic (default-deny cross-pod), WHILE gateway→pod control,
  pod→host DNS/DHCP, and pod→internet egress continue to work

### Requirement: Incus pods live in the `default` project, on the `podbay` storage pool

Pods SHALL be created in Incus's **`default`** project. `PODWAY_INCUS_PROJECT` MAY override it, and
the code default SHALL match reality so an unset variable does not silently target a project that
does not exist. A separate `podbay` project existed from an early bootstrap but was always empty and
was deleted on 2026-09-04; defaulting to it was a latent bug.

The storage pool SHALL remain named `podbay`. Incus has no `storage rename`, and recreating the pool
would mean relocating every pod's home volume — so this name is permanent by design, not a leftover
of the podbay→podway rename, and SHALL NOT be "cleaned up".

#### Scenario: The project default matches the live project

- **WHEN** `PODWAY_INCUS_PROJECT` is unset
- **THEN** the provider SHALL target the `default` project, where pods actually live

#### Scenario: The pool name is deliberate

- **WHEN** a rename sweep encounters the pool name `podbay`
- **THEN** it SHALL be left alone, because renaming it is not possible without moving every volume

### Requirement: Home volume is a separate block device mounted at /home/dev

The pod's `/home/dev` workspace SHALL live on a SEPARATE per-pod custom volume, distinct from the
instance's root disk, so it survives instance recreation (the upgrade flow). New volumes SHALL be
created as BLOCK volumes (native ext4) and attached with NO `path` (Incus forbids a path on a
block custom volume); an in-guest `podway-home-mount` service SHALL format the volume ext4 on
first boot and mount it at `/home/dev` before the agent starts. The provider's disk-device
resolution SHALL be content-type aware: a LEGACY `filesystem` (9p-shared) volume still REQUIRES a
`path`, so recreating an older pod SHALL keep working.

#### Scenario: New pod uses a block home volume

- **WHEN** a new pod is provisioned
- **THEN** its home volume SHALL be a block (ext4) custom volume attached without a `path`, and
  the in-guest mount service SHALL mount it at `/home/dev` before the agent starts

#### Scenario: Legacy filesystem volume keeps its path

- **WHEN** a pod whose home volume is a legacy `filesystem` (9p) volume is recreated (e.g. via an
  image update)
- **THEN** the home disk device SHALL be attached WITH a `path` of `/home/dev`, so the legacy pod
  still mounts correctly

### Requirement: Swap is provisioned on top of the disk quota

The per-pod swapfile (size `min(RAM, 4GiB)`) lives ON the home volume, so the provider SHALL
provision the volume at `diskGb + swapReserve` where `swapReserve = min(RAM, 4GiB)` — leaving the
tier's advertised `diskGb` fully usable to the owner rather than consumed by swap. Volume sizing
SHALL remain grow-only: because the home volume is a block device Incus cannot shrink, a resize that
LOWERS RAM (and therefore the swap reserve) SHALL NOT reduce the volume below its current size.
(Cloud/Incus only; a self-host Docker pod leaves swap to the host and is unaffected.)
A size's `diskGb` is 6 GB per GB of RAM (Mini 6 · Small 12 · Medium 24 · Large 48 · XL 96 GB). Disk is
grow-only, so an existing pod keeps its current volume; the new sizes apply to new pods and resizes.

#### Scenario: New pod's volume includes the swap reserve

- **WHEN** a pod of a tier with `diskGb` disk and `RAM` memory is provisioned
- **THEN** its home volume SHALL be created at `diskGb + min(RAM, 4)` GiB, so the owner keeps the
  full advertised `diskGb` usable after the swapfile exists

#### Scenario: Lowering RAM never shrinks the volume

- **WHEN** a pod is resized to less RAM (a smaller swap reserve) while its disk high-water is unchanged
- **THEN** the home volume SHALL stay at its current size rather than attempt a shrink Incus would reject

### Requirement: Incus pod root disk is an explicit, grow-only 20 GiB

The Incus provider SHALL give every pod's instance an explicit local `root` disk device with a `size`
(default 20 GiB, `PODWAY_INCUS_POD_ROOT_GB`, never below 10) on create AND on the update recreate, rather
than inheriting the box `default` profile's root, which has no size and so is Incus's built-in 10 GiB (the
OS alone filled it to 56–90 %). On an update the size SHALL be the larger of the configured size and the
old instance's own `root` device size, so a root grown by hand is never shrunk (Incus cannot shrink a
block volume and would fail the recreate). The size is NOT set on the `default` profile: that would resize
every instance at once. The root zvol is a thin ZFS clone, so the larger size costs box disk only as a pod
fills it. Inside the guest, `pb_grow_root` (refresh-common.sh, run by init.sh every boot) grows the root
partition and ext4 to the disk, finding the disk by the `/` mount — some pods have home on `sda` and root on
`sdb`, where the image's `incus-growpart.service` (hard-coded `/dev/sda`) fails. A pod that is not
recreated keeps its 10 GiB root until an update or a manual `incus config device override … root size=…`
plus restart (a live override does not reach the running guest). Self-host (`LocalProvider`): not
applicable — a Docker pod's root is the host's overlay storage with no per-pod size; `pb_grow_root` skips
a non-block root.

#### Scenario: New pod

- **WHEN** an Incus pod is created
- **THEN** its instance SHALL carry `root: {type: disk, path: /, pool, size: 20GiB}`

#### Scenario: Update of a 10 GiB pod

- **WHEN** a pod whose root is inherited from the profile is updated
- **THEN** the new instance's root SHALL be 20 GiB and the guest SHALL grow `/` to it at boot

#### Scenario: Update never shrinks

- **WHEN** a pod whose root device was grown to more than the configured size is updated
- **THEN** the new instance SHALL keep that larger size

### Requirement: Persistent filesystem across suspend and instance replacement

A pod's home volume SHALL persist its contents across suspend/resume and across instance
replacement, so the user's workspace and the in-pod CLI login survive.

#### Scenario: Survives suspend/resume

- **WHEN** a pod is suspended and later resumed
- **THEN** files written before suspend SHALL still be present after resume

#### Scenario: Survives instance replacement

- **WHEN** a pod's compute instance is replaced (e.g. an image update that recreates the instance)
  but its home volume is retained and reattached
- **THEN** the workspace contents, the agent's plan/data, and the in-pod CLI login SHALL remain
  intact

### Requirement: Explicit suspend and resume with keep-awake

`sleep` and `wake` SHALL implement the EXPLICIT user "suspend" and "resume" verbs — a plain
stop/start of the instance — NOT an idle-triggered auto-sleep. There is no automatic idle sweep.
Suspend frees the box's reserved CPU/RAM while the data persists on the separate home volume;
resume is a cold boot where the in-pod agent resumes via `claude --continue`. A `keepAwake` flag
SHALL be settable via `setKeepAwake` so a pod stays up (e.g. during an active Remote Control
session).

#### Scenario: Suspend then resume

- **WHEN** `sleep` is called and then `wake`
- **THEN** the pod SHALL stop (freeing its reserved compute) and later cold-boot back to running,
  with the workspace and login intact and the agent resuming its prior conversation

#### Scenario: keepAwake is recorded

- **WHEN** `setKeepAwake(id, true)` is called
- **THEN** the keep-awake flag SHALL be persisted on the pod and reflected in its `PodInfo`, so
  nothing auto-suspends it (the idle policy was deleted on 2026-09-04)

### Requirement: A suspended pod's machine can be removed and built again on its home

A provider MAY implement `dropMachine(id)` and `rebuildPod(input)` (the Incus provider does; `LocalProvider`
does not, so self-host never removes a machine). `dropMachine` SHALL delete only the instance and its root
disk, never a volume. Right before the delete it SHALL check that the instance is `Stopped`, that its home
device is the pod's own custom volume, that this volume exists, that no other disk is attached and that no
`<pod>-prev` instance is left; if any check fails it SHALL change nothing and return `false`. `rebuildPod`
SHALL refuse when the home volume is missing (it SHALL NOT create an empty one), snapshot the home, grow it
to the pod's recorded size, and create the machine from the current image with the same init files as a new
pod (spec, secrets, `.claude` layer) plus the settings the owner changed after launch.

#### Scenario: Only the machine goes

- **WHEN** `dropMachine` runs on a stopped pod with its home on its own volume
- **THEN** the instance is deleted, the home volume stays, and the result is `true`

#### Scenario: A failed check changes nothing

- **WHEN** the instance is not `Stopped`, or the home volume is missing, or the home is not on its own volume
- **THEN** nothing is deleted and the result is `false`

#### Scenario: A failed rebuild keeps the home

- **WHEN** building the machine fails
- **THEN** the half-made instance is removed, the home volume stays, and a later `rebuildPod` starts clean

### Requirement: Resize reserved compute and grow the home volume

`resize` SHALL change a pod's reserved CPU/RAM and (grow-only) disk. It SHALL apply the change
with a brief suspend (stop → reconfigure limits + grow the home volume → start if it was running),
since reserved limits cannot change on a running instance. Disk SHALL only grow; callers pass the
high-water-mark diskGb. A provider that cannot resize SHALL throw a `ProviderError` with code
`unsupported`.

#### Scenario: Resize a running pod

- **WHEN** `resize(id, resources)` runs on a running pod
- **THEN** the pod SHALL be briefly stopped, its CPU/RAM limits reconfigured, its home volume
  grown to the requested (larger) size, and then restarted

### Requirement: Update image in place keeping the volume

`updateImage` SHALL move a pod to a new base image while retaining and reattaching its home
volume, so `~/work`, the agent's data, and the in-pod CLI login all survive. A running pod SHALL
cold-restart (the live conversation ends; the agent resumes via `claude --continue`); a suspended
pod SHALL be left stopped so the update applies on its next start (never waking a suspended pod
just to update it).

An update SHALL NEVER delete the pod's VM before its replacement exists and has started. The provider
SHALL park the old VM as `<id>-prev` (home volume detached — Incus refuses one block volume on two
VMs), create and start the new VM, and delete `<id>-prev` only after that succeeds. On ANY failure in
between it SHALL remove the half-made VM and put `<id>-prev` back exactly as it was (devices, name,
running state), then report the failure. If a crash leaves only `<id>-prev`, the next update SHALL
restore it instead of answering "not found". Rationale: on 2026-09-29 delete-then-create on a broken
image (its ZFS `.block@readonly` snapshot never existed) left podway dev GONE for 3.5 hours.

#### Scenario: The new image cannot be instantiated
- **GIVEN** a running pod and an image whose clone fails
- **WHEN** the pod is updated
- **THEN** the update SHALL fail AND the pod SHALL be running on its previous VM with its home volume

Before an update or a resize stops a pod, the provider SHALL snapshot its home volume (kept 7 days) and
SHALL ensure the volume carries the daily snapshot policy (`@daily`, 7-day expiry; new volumes are
created with it). If the snapshot fails, the operation SHALL NOT start. Rationale: podway dev's home
had zero snapshots when its VM was lost.

#### Scenario: A crash mid-swap
- **GIVEN** only `<id>-prev` exists (home detached)
- **WHEN** the pod is updated again
- **THEN** `<id>-prev` SHALL be restored as `<id>` before the update proceeds

An update SHALL also deliver the environment's CURRENT `.claude` config layer (when the caller
supplies it) and clear the volume's seed marker before restarting the agent, so the in-pod seed
re-runs and skills/rules shipped after the pod's creation reach it. Rationale: the recreate wipes
the layer's staging path on the ephemeral rootfs while the persistent volume still carries the
seed-once marker — without this, an image update NEVER refreshed the config layer (found live
2026-07-28). Layer delivery is best-effort: its failure SHALL NOT fail the image update.

An update SHALL also refresh the pod's DB-derived display name (`podName`) in the preserved pod-spec
from the current pod record, rather than keeping the value the pod was created with. The spec is
otherwise preserved verbatim across the recreate, which froze a dashboard rename — the in-pod greeter
re-applies `podName` as the agent-app session title on every fresh session, so a stale value reverted
the owner's rename after each update (owner report 2026-08-30).

#### Scenario: Update preserves the workspace

- **WHEN** `updateImage(id, image)` runs on a running pod
- **THEN** the instance SHALL be replaced from the new image, the same home volume SHALL be
  reattached, and the workspace plus login SHALL remain intact after the pod restarts

#### Scenario: Update refreshes the config layer

- **WHEN** `updateImage` runs on a running pod with a supplied current `.claude` layer
- **THEN** the provider SHALL push the layer, clear the seed marker, and restart the agent after
  both — so the seed re-runs with the fresh layer present

#### Scenario: Update refreshes the display name

- **WHEN** `updateImage` runs on a pod whose display name was changed (in the dashboard) after creation
- **THEN** the preserved pod-spec's `podName` SHALL be set to the current name, so the agent-app session
  title reflects the rename rather than reverting to the launch-time name

#### Scenario: Layer delivery fails

- **WHEN** pushing the layer or clearing the marker fails
- **THEN** the image update SHALL still complete, and the pod keeps its existing layer

### Requirement: Config and setup injection at first boot

On first provision the provider SHALL seed the pod with the environment's `.claude/` config layer,
the resolved permission preset, and the pod-spec, and SHALL run the environment's `setup` steps
once before the agent CLI is available. It SHALL NOT inject model credentials.

#### Scenario: Config seeded once

- **WHEN** a pod is first provisioned from a `ResolvedPod` with a `.claude/` layer and setup steps
- **THEN** the `.claude/` config, permission preset, and pod-spec SHALL be present in the pod and
  the setup steps SHALL have run before first agent start; a later resume SHALL NOT re-run setup

#### Scenario: No credential injection

- **WHEN** provisioning any pod
- **THEN** the provider SHALL NOT write any model API key, auth token, or auth base-url into the
  pod

### Requirement: Exec and endpoint access

The provider SHALL run a one-off command in a pod via `exec` and SHALL expose the pod's agent
endpoint (the address the control plane connects to for the terminal bridge) via `endpoint`.

#### Scenario: Exec returns result

- **WHEN** `exec(id, ["echo", "hi"])` runs on a running pod
- **THEN** it SHALL return the command's exit code and captured output

#### Scenario: Endpoint resolves for a running pod

- **WHEN** `endpoint(id)` is called for a running pod
- **THEN** it SHALL return a reachable address for that pod's agent port

#### Scenario: The primary interface is picked over a virtual/bridge interface

- **GIVEN** an Incus pod reports network state for multiple interfaces, including its real primary
  NIC and one or more virtual/bridge interfaces a workload created (`docker0`, `br-<hex>`, `veth*`,
  `virbr*`, `cni*`, and similar)
- **WHEN** the provider resolves the pod's instance IP for its endpoint
- **THEN** it SHALL skip loopback and every virtual/bridge interface and return the primary
  interface's global IPv4 address — never a bridge's address, which is reachable only inside the
  pod (e.g. a Docker-running app-pod's `172.x` bridge IPs) and would otherwise strand the pod
  "waking" because the gateway can never reach it for a health probe

### Requirement: Teardown removes all pod infrastructure

`destroy` SHALL remove both the compute instance and the home volume for a pod, leaving no billable
resources behind.

#### Scenario: Destroy is complete

- **WHEN** `destroy(id)` completes
- **THEN** neither the instance nor the home volume for that pod SHALL remain, and `getPod(id)`
  SHALL report the pod as gone

### Requirement: Incus pod guest memory is private and mergeable

The Incus provider SHALL back a pod VM's guest RAM with anonymous private memory that KSM may merge
(`mem0` = `memory-backend-ram`, `share = "off"`, `merge = "on"`) on launch, resize and image update,
when the pod's home is a block volume. A pod with a legacy filesystem home SHALL keep Incus's default
backing. The provider SHALL NOT use `share = "off"` on a memfd backend: on 2026-09-25 that kept a second
copy of every page and doubled pod memory.

Each guest page SHALL occupy host memory at most once. The change SHALL be judged by whole-box
available memory over hours, not by KSM's merged-page counter.

The provider SHALL enable free-page reporting on the pod VM's balloon device on launch, resize and
image update, so memory the guest frees is released to the host. Measured 2026-09-28: a 1.2 GB guest
allocation freed returned to the host within 40 seconds.

Inside the pod, the pod-agent SHALL lower the guest's free-page reporting block size from the kernel
default (order 9, 2 MB) to order 3 (32 KB), never raising a lower value, and SHALL compact guest memory
every hour even while the pod is busy, so fragmented free memory is also returned. Measured 2026-11-10:
afisha crawler used 1.9 GB but the host held 12.6 GB for it; on test:2 order 5 returned 461 MB of
1.4 GB free within a minute. Order 5 still left 12.6 GB box-wide in smaller free pieces (2026-12-07);
order 3 returned a further 110 MB on test:2 within a minute with no measurable extra qemu CPU.

On every box (box 1 and each box in `scripts/incus/boxes.txt`, installed by `scripts/incus/box/install.sh`),
`podway-cpu-share` SHALL run every minute and move each pod's qemu process (all its threads) out of the shared
`incus.service` cgroup into its own transient systemd scope `podway-<pod>.scope` under `podway.slice`
(CPUWeight 1000 against system.slice's 100), with CPUWeight = 100 x the pod's vCPUs (a quarter of that for the
pods in the service's `LOW` list), once that qemu is at least `MIN_AGE_S` (300 s) old, so a booting pod is
never moved. Without it the kernel shared CPU per THREAD, so a pod with 8 busy vCPUs starved a pod with one
busy thread whatever its size. There is NO CPUQuota: the vCPU count already caps the guest, and a quota
(first shipped at vCPUs x 100%) only throttled whole qemus whose I/O threads added to a busy boot (a booting
Uptime Kuma pod: 8 s throttled in 28 min), so the script clears any quota it finds. Scopes are ordered before
`incus-startup.service`, so a host shutdown still stops VMs through Incus first. When qemu exits (stop,
restart, move) the empty scope is dropped and the next run adopts the new process; it SHALL NOT restart,
pause or resize a pod.
Proof on box 1 (2026-12-14), two scratch VMs pinned to the same 2 host cores, a 4-vCPU VM running 4 busy
loops: a 2-vCPU VM's single busy thread ran at 51% of its uncontended speed with the shared cgroup and 94-98%
with per-pod scopes; restart, stop and start re-adopted the new qemu. On Phoenix, a scratch VM adopted 12 s
into boot booted in the same 43 s as one left alone.

On the box, `podway-mem-pressure` SHALL reclaim guest page cache only when host MemAvailable is below
6 GiB (stopping at 10 GiB), SHALL skip pods whose guest MemFree is above 20% of their RAM, and SHALL
compact the guest after each reclaim so the freed pages can be reported back.
Every such reclaim SHALL be file-only: guest kernel 6.8 has no `swappiness=` argument to
`memory.reclaim`, so the script SHALL set the guest's `vm.swappiness` to 0 for the write and restore it.

With `CAP_PCT` set (0 = off, the default), the script SHALL also cap file cache on pods of at least
`CAP_MIN_RAM_GB` (8) when the box is NOT under pressure: a pod whose cache is above `CAP_PCT` of its RAM
SHALL be asked for the excess, at most `STEP_GB` per `COOLDOWN_S`, never below `MIN_CACHE_GB`, and SHALL
be skipped while its evicted cache comes back (`workingset_refault_file`) faster than `REFAULT_MB` per
minute, because that cache is a working set.
Pilot 2026-12-08 on test:2 (4 GB, cap 15%, 1 GB cold read every 20 min, 200 MB hot file re-read every
30 s): each cold read was reclaimed within a minute (618/580/888 MB asked, host RSS −0.5/−0.65/−0.85 GB),
steady host RSS 3.0 GB vs 3.5–3.8 GB uncapped, zero swap-out from the capped reclaims (pswpout flat), I/O
PSI some avg60 ≤ 1.8% (mostly < 0.6%); a cap below the hot set refaulted 10–40 MB/min, hence `REFAULT_MB`.

#### Scenario: A new or updated pod
- **WHEN** the provider creates, resizes or recreates a pod VM whose home is a block volume
- **THEN** the VM's guest RAM SHALL be anonymous, private and mergeable
- **AND** the balloon device SHALL have free-page reporting on

#### Scenario: A pod with a legacy filesystem home
- **WHEN** the provider recreates a pod VM whose home is a filesystem volume
- **THEN** the guest RAM backing SHALL be Incus's default
- **AND** the balloon device SHALL have free-page reporting on

#### Scenario: No second copy
- **GIVEN** a pod VM started with the private backing
- **WHEN** the guest has touched N GiB of RAM
- **THEN** the host memory held for that VM SHALL be about N GiB or less, never about 2N

#### Scenario: A busy pod with fragmented free memory
- **GIVEN** a pod VM that is never idle, with GBs free inside it in pieces smaller than 2 MB
- **WHEN** the pod-agent has started and an hour has passed
- **THEN** the host memory held for that VM SHALL drop to about what the guest uses plus its cache

#### Scenario: A guest frees memory
- **GIVEN** a running pod VM with free-page reporting on
- **WHEN** the guest frees 1 GB it had used
- **THEN** within a minute the host's memory held by that VM SHALL drop by about 1 GB

### Requirement: The box caches each pod block once

On the Incus box, ZFS SHALL cache only metadata for pod home volumes, because the pod caches its own
home data. Root and image blocks SHALL stay fully cached, because pods cloned from one image share them.
The ZFS cache (ARC) SHALL have a maximum well below half of box RAM (16 GiB on the 125 GiB box). New home
volumes SHALL inherit this policy. These settings SHALL survive a box reboot.

#### Scenario: A new home volume
- **WHEN** the provider creates a home volume for a new pod
- **THEN** that volume SHALL cache only metadata in ARC

#### Scenario: After a box reboot
- **WHEN** the box restarts
- **THEN** the ARC maximum and the home-volume cache policy SHALL be the same as before the restart

### Requirement: The box takes back pod cache only under memory pressure

A box watcher SHALL ask pods to give back page cache ONLY when the box's available memory is below a
low mark, and SHALL stop once it is above a high mark. It SHALL ask through the pod's own memory
reclaim, so the pod drops its least recently used pages first. It SHALL limit how much it takes from
one pod at a time and how often, SHALL skip pods on an exclude list, and SHALL skip a pod that does not
answer within a few seconds. It SHALL NOT restart, pause or resize any pod. It SHALL support a dry-run
mode that only logs what it would do.

#### Scenario: Box has enough memory
- **GIVEN** box available memory is above the low mark
- **WHEN** the watcher runs
- **THEN** it SHALL take nothing from any pod

#### Scenario: Box is short on memory
- **GIVEN** box available memory is below the low mark
- **WHEN** the watcher runs in `on` mode
- **THEN** it SHALL ask the pods with the most page cache to reclaim a bounded amount each
- **AND** it SHALL NOT ask a pod on the exclude list or one it asked within the cooldown

#### Scenario: A frozen pod
- **WHEN** a pod does not answer the watcher within the timeout
- **THEN** the watcher SHALL skip that pod and continue with the others

### Requirement: Box memory stats come from the box itself

The Incus box SHALL publish its own memory numbers at least once a minute: total RAM, available RAM,
ZFS cache size, memory saved by KSM, and each pod VM's resident memory on the host. The provider's box
stats SHALL use them when they are at most five minutes old, and SHALL otherwise fall back to Incus's view
and mark the stats as not host-measured. Incus's own "used" counts guest RAM (a memfd) as reclaimable
cache: on 2026-10-01 it showed 81 GB free on a box with 28 GB available. The admin box page SHALL warn
when the stats are not host-measured and SHALL NOT claim spare capacity from Incus's view.

#### Scenario: Fresh box numbers
- **GIVEN** the box published its memory one minute ago
- **WHEN** the admin box page loads
- **THEN** used RAM SHALL be total minus available, and each pod SHALL show its memory on the host

#### Scenario: Stale or missing box numbers
- **GIVEN** the box has not published for more than five minutes
- **WHEN** the admin box page loads
- **THEN** it SHALL show a warning that the RAM numbers overstate free memory

### Requirement: A provider can switch a running pod to an app bundle (fast-ship-loop, in progress)

`SandboxProvider.applyBundle(id, bundle)` SHALL switch a running pod to an app bundle without recreating
it. On Incus the pod SHALL download the archives from the build box (`<baseUrl>/<id>/core.tar.gz`,
`<baseUrl>/parts/<name>.tar.gz`) and only the CLI parts it lacks; the SHA256SUMS it checks against SHALL
arrive over the Incus API (the trusted channel), and the bundle's own `podway-bundle-apply` SHALL run only
after its core passed that check. After the switch the provider SHALL run `podway-refresh`, restart
pod-agent and wait (60 s by default) for `/healthz` to report the new `bundleId`; otherwise it SHALL roll
back and restart again. Every field of the delivery SHALL be validated before it reaches a shell or a URL.
The result is `ok`, or `refused` (nothing changed), `rolled_back`, `failed`, `unreachable` or
`unsupported`. The self-host `LocalProvider` SHALL answer `unsupported` (edition difference: bundle
updates are cloud-only for now; self-host updates by image). `PodService.applyPodBundle` SHALL store the
pod's new `bundleId` only on `ok`, and SHALL record `bundle_applied` or `bundle_failed`.

Disk (the pod's root disk is ~9.6 GB and the CLI parts unpack there): `podway-bundle-apply install` SHALL
first delete CLI parts that neither the current release, a stable path, nor the incoming bundle uses (never
the current release's — a rollback returns to them), then require free space for the UNPACKED size of only
the parts the pod lacks (each archive's gzip size field) plus 100 MB, counting a staged archive on the same
disk only until it is unpacked: each archive SHALL be deleted right after it unpacks, biggest first. Staging
stays on the root disk (`/var/tmp/podway-bundle`), not the owner's home volume: root runs the bundle's
apply script from there, and a directory the `dev` user owns could be swapped under it. A refused apply
SHALL leave no staged archives behind. Install, rollback and gc SHALL run one at a time (a lock); under it, install SHALL
first delete what an earlier, cut-off apply left — half-unpacked parts (`cli/*.tmp`), an unpacked core
(`releases/.incoming`) and every other staging dir under `/var/tmp/podway-bundle` — BEFORE measuring free
space, so those leftovers never refuse the retry (2026-12-01: an overload cut off night applies on 4 pods,
each kept ~870 MB and hit 92–94% disk). Measured 2026-11-30 (0.8.142, Claude 2.1.332 + Codex 0.172.0,
~1.3 GB unpacked): the old "3x the archives + 200 MB" asked 1793 MB and refused test:2 at 1156 MB free;
the new check asks ~1050 MB and the switch left 370 MB, 1663 MB after gc.

Rollback window + periodic gc: `podway-bundle-apply gc` SHALL delete every release but the current and the
previous, every CLI part neither of them (nor a stable path) uses, and staging dirs under
`/var/tmp/podway-bundle` older than 6 h. The previous release, with its CLI parts, SHALL stay a rollback target
only while the current release is under 24 h old (the `current` link's mtime is the switch time) AND the root
disk has at least 1.5 GB free; past either, gc SHALL delete it, its parts and the `previous` record, and a later
`rollback` SHALL refuse ("no previous release") changing nothing. gc SHALL never drop it within 10 min of a
switch (applyBundle's health check may still roll back). A rollback to a previous release whose parts are gone
SHALL keep the newer CLI's links instead of dangling. gc SHALL never delete a CLI part that is in use, however long the list of used paths is. gc SHALL run after every successful apply, from pod-agent
(as root) 15 min after start and every 6 h, and from `podway doctor --fix` on a low root disk — the post-apply
run alone left ~1.3 GB of old parts on pods whose apply was cut off (inevitable-mollusk, 0.8.145, 93% full,
2026-12-01).

#### Scenario: pod-agent does not come back on the new bundle
- **WHEN** `/healthz` does not report the new bundle within the wait
- **THEN** the pod is switched back to its previous release, pod-agent restarts, and the result is `rolled_back`

#### Scenario: The rollback window ends
- **WHEN** gc runs and the current release is 24 h old, or the root disk has under 1.5 GB free (and the switch was over 10 min ago)
- **THEN** the previous release, its CLI parts and the `previous` record are deleted, and `rollback` refuses without changing anything

#### Scenario: A pod-agent-only bundle
- **WHEN** the pod already has every CLI part the bundle names
- **THEN** only the core archive is downloaded

#### Scenario: A bundle that brings new CLI versions on a pod with ~1.2 GB free
- **WHEN** the new parts unpack to less than the free space minus 100 MB, with their archives staged on the root disk
- **THEN** the install SHALL proceed, deleting each archive once unpacked, and SHALL NOT delete the current release's parts before the switch
