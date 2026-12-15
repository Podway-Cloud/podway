## Why

Box 1 (podbay-box-1, Germany, 128 GB) is at its RAM ceiling and cannot take more memory. The owner
ordered a second Incus box in Phoenix, USA (GTHost, 13 Dec 2026). Today the code assumes one box: one
Incus endpoint, one pod subnet (10.200.0.0/24), one RAM gate summing every pod, and `provider === "incus"`
checks in the web app.

## What Changes

- **Box registry (env).** Every Incus box is a provider. Box 1 stays `incus` (`PODWAY_INCUS_*`,
  `PODWAY_BOX_RAM_GB`, unchanged). More boxes: `PODWAY_INCUS_BOXES=phx` → provider `incus-phx`, from
  `PODWAY_INCUS_PHX_URL` (+ optional `_CLIENT_CERT/_CLIENT_KEY/_REGION/_RAM_GB`). `pods.provider`
  already routes every pod call, so no schema change.
- **Per-box subnet.** Box 2 pods on 10.201.0.0/24, Incus API on 10.77.0.11:8443 (`bootstrap-box.sh`
  takes `POD_NET`/`WG_ADDR`).
- **Per-box RAM gate.** Each box's overcommit ceiling counts only its own pods.
- **Placement.** An account's new pod goes to the box of its newest pod (existing users stay on box 1).
  An account with no pods takes the first box in `PODWAY_NEW_POD_BOXES` with room. Unset = box 1.
- **Networking: one gateway, two boxes (owner's option C).** The single Frankfurt gateway (and web)
  get a second WireGuard peer for the Phoenix box. No US gateway now.
- **Ops parity on box 2:** image copy, bundles, backups, box units, watchdog, admin box page.
- Self-host is unaffected (`local` provider, no Incus env).

## Capabilities

### Modified Capabilities
- `control-plane`: the box RAM gate is per box; new-pod placement across boxes.

## Impact

- Code: `packages/provider/src/incus/config.ts` (`loadIncusBoxes`), `packages/control-plane/src/service.ts`
  (gate + placement), web/gateway provider wiring, `isIncusProvider` (`@podway/shared/boxes`),
  `scripts/incus/bootstrap-box.sh`.
- Infra (owner-gated): Fly secrets `PODWAY_WG_CONF` (web + gateway) and the box-2 env, gateway-then-web
  deploy, box 2 bring-up.
- No DB migration.
