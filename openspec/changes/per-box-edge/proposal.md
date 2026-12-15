## Why

Fly outbound bandwidth is the biggest Fly cost (~$13 per 30 days, ~650–700 GB, +65%). Measured
14 Dec 2026: the gateway machine sends 22–29 GB/day; in two sampled 10-minute windows ~70% of it was
pod app responses (:3000) that the gateway forwards from a box over WireGuard to a visitor. Those bytes
already sit on our own box; Fly only relays them. Phoenix pods also cross the Atlantic twice for a US
visitor (US → Fly edge → fra → Phoenix → back): the 3.7 MB "podway support" asset takes 0.9–2.0 s from
next to the box via Fly, 0.13–0.4 s direct.

## What Changes

- **Box edge.** Each Incus box can run the gateway's own preview proxy (`GatewayServer` in `edge` mode,
  one bundled file) behind Caddy. It serves `<slug>.podway.site` and custom domains of pods ON THAT BOX:
  owner-only auth, the preview handshake + sliding cookie, waiting for a starting pod, badge, framing
  and forwarded headers, app websockets. Terminals, relays and every sweep stay on the Fly gateway.
- **The Fly gateway stays the authority.** A box has no DB access and no `BETTER_AUTH_SECRET`; it asks
  the gateway over WireGuard (`/edge/route`, `/edge/token`) with a per-box token derived from the
  secret, and is answered only about its own pods. Short caches; stale-if-error for 10 min.
- **DNS per pod, flag per box.** `PODWAY_EDGE_BOXES` lists the boxes whose edge is live; a gateway sync
  gives every pod on such a box an A record `<slug>.podway.site → box IP` (TTL 60, DNS only). The
  `*.podway.site` wildcard keeps pointing at Fly, so any pod without a record is served by Fly exactly
  as today. Rollback = drop the box from the list (records deleted on the next pass, ≤ 2 min).
- **TLS on the box.** Caddy: one `*.podway.site` wildcard via Cloudflare DNS-01, custom domains on
  demand (HTTP-01/TLS-ALPN) gated by the edge's `tls-ask`.
- **Custom domains** keep working: new ones can CNAME to `<slug>.podway.site` and then follow the pod's
  box; legacy ones (CNAME `cname.podway.site`, apex A to the Fly anycast IP) stay on Fly until moved.

Nothing changes for any pod until the owner adds a box to `PODWAY_EDGE_BOXES`.

## Impact

- Code: `packages/gateway` (`edge.ts`, `edge-dns.ts`, `edge-main.ts`, edge mode in `server.ts`, wiring in
  `main.ts`), `scripts/incus/box/podway-edge/`. No schema change. Cloud only (self-host has no boxes).
- Supersedes multi-box-us phase 7 (US gateway region): a US visitor of a Phoenix pod connects to
  Phoenix directly, without a second Fly gateway, per-machine WG keys or a sweep leader.
- Box IPs become public web endpoints (80/443).
