## ADDED Requirements

### Requirement: Pods are placed on and gated per Incus box

Each Incus box SHALL be a provider: box 1 is `incus` (`PODWAY_INCUS_*`,
`PODWAY_BOX_RAM_GB`), further boxes are listed in `PODWAY_INCUS_BOXES` and named `incus-<id>`
(`PODWAY_INCUS_<ID>_URL`, optional `_CLIENT_CERT`/`_CLIENT_KEY`/`_REGION` falling back to box 1, and
`_RAM_GB` = that box's ceiling). A pod's `provider` column is its box; a pod whose provider is unknown
counts as box 1. Each box's gate counts only its own pods. Every box runs the same pinned image.
A NEW pod lands on the box of the owner's newest pod (an account's pods stay together). An account with
no pods takes the first box in `PODWAY_NEW_POD_BOXES` (box ids or provider names; an unknown one is ignored) with room under its ceiling, else the first
listed (and is refused there); unset means box 1. With one box configured, placement is always box 1
and the gate counts every active pod — the pre-multi-box behaviour. Pods never move between boxes.

#### Scenario: Two boxes are gated and filled separately

- **WHEN** box 1 is at its ceiling, `PODWAY_NEW_POD_BOXES` lists box 1 then box 2, and a new account launches
- **THEN** the pod SHALL land on box 2 (box 1's pods do not count against box 2's ceiling)
- **AND** an account that already has pods on box 1 SHALL still land on box 1, and be refused there when it is full

### Requirement: Every Incus box serves its own image, bundles and health

Every box SHALL hold the promoted pod-base image under the same fingerprint and alias: the promote step
copies it to every box listed in `scripts/incus/boxes.txt` over SSH as `builder@<host>` (`incus image
export` on box 1, `rsync`, `incus image import` there; a box already holding the fingerprint is skipped) and SHALL refuse to move `pod-base` anywhere
unless the image is on every box; then `pod-base` moves on each. App bundles are uploaded to every box
before they are recorded, and a box with `PODWAY_INCUS_<ID>_BUNDLE_URL` has its pods fetch bundles from
that URL (else `PODWAY_BUNDLE_BASE_URL`). Image pruning applies the same keep rule on every box. The
gateway probes every box's Incus API: losing box 1 restarts the gateway as before; losing any other box
SHALL only alert ops. An admin MAY pin a new pod to a configured box at launch (the box gate still
applies; anyone else's pick is ignored); admin pages show each pod's box once there is a second box.
On the Fly side, a WireGuard config with more than one peer has box 1's `10.77.0.0/24` claim narrowed
to `10.77.0.1/32`. `bootstrap-box.sh` finds its pool disks by content: OS on md RAID1 = a partition on
both disks; OS on one plain disk = a partition after the OS mirrored with the whole other, empty disk.
With an empty `boxes.txt` and no `PODWAY_INCUS_BOXES`, all of this is the one-box behaviour.

#### Scenario: A second box is down

- **WHEN** the gateway cannot reach box 2's Incus API for several checks in a row
- **THEN** ops SHALL get one alert naming that box
- **AND** the gateway SHALL NOT restart

#### Scenario: The image did not reach every box

- **WHEN** promote cannot find the new image on a box listed in `boxes.txt`
- **THEN** promote SHALL fail and `pod-base` SHALL stay where it was on every box
