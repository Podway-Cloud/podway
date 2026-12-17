## Context

One Fly gateway (`podway-gateway`, fra, 1 machine) proxies every preview, custom domain and terminal to
pods on two Incus boxes over WireGuard: box 1 (5.9.115.219, pods 10.200.0.0/24, wg 10.77.0.1) and
Phoenix (216.106.184.218, pods 10.201.0.0/24, wg 10.77.0.11). `*.podway.site` is a wildcard CNAME to
`podway-gateway.fly.dev`; custom domains CNAME to `cname.podway.site` (covered by that wildcard) or
point an apex A at the Fly anycast IP, with Fly-issued certs.

### Phase 0 — what Fly's outbound bytes are (measured 14 Dec 2026, read-only)

- Fly Prometheus, gateway: `fly_instance_net_sent_bytes` 165 GB / 7 d (22–29 GB/day, rising) — this is
  the ~650–700 GB/month bill. `fly_edge_data_out` is only 28 GB / 7 d, so the edge metric undercounts;
  podway-web sends 12 GB / 7 d.
- Box side (`tcpdump` on wg0, payload bytes, 2 × 10 min): pods → gateway 101 MB / 20 min ≈ 7.3 GB/day,
  almost all from port 3000 (app responses); gateway → boxes ≈ 1.4 GB/day (requests, Incus API).
  In the 15 min Fly window that overlapped, gateway sent 106 MB ≈ 75 MB forwarded pod responses
  + WG to boxes + DB/overhead → the box edge removes ~70% of the bill (the visitor-facing part).
- Top consumers (20 min sample, pod → gateway): podway support (Phoenix) 61 MB, ogo.co.il dev 25 MB,
  dedistock.com 6 MB, podway ops / The Observatory / Ulpan ~1 MB each; everything else < 0.5 MB.
  One owner pod dominates; samples are short, so treat the ranking as indicative.

## Goals / Non-Goals

Goals: visitor bytes for previews and custom domains go box ↔ visitor; a US visitor of a Phoenix pod
connects to Phoenix; no secret or DB credential on a box; per-box, instantly reversible cut-over;
zero change until switched on. Non-goals now: terminals on the box (tiny bandwidth; latency only),
relays, CDN caching, IPv6 on Phoenix (it has none).

## Decisions

### E1. The edge is the gateway's own proxy, not a new proxy
`edge-main.ts` builds `GatewayServer({ edge: true, ...edgeClient() })` — the same `handlePreviewHttp` /
`handlePreviewUpgrade` (incl. the #949 socket-leak fix), handshake, sliding cookie, badge, framing,
forwarded headers and status pages as Fly. Edge mode: `listen()` starts no sweep, an upgrade that is
not a preview/custom host is refused (terminals/relay stay on Fly). Bundled with esbuild into one
~600 KB file (no DB/control-plane code; `server.ts` no longer imports `ControlError` at runtime).
Caddy terminates TLS only — clearly simpler than ACME in Node (wildcard DNS-01 + on-demand + renewal
for free). Caddy appends the client to `X-Forwarded-For`; the edge trusts its LAST entry only from
loopback (`clientIp(..., behindLocalProxy)`).

### E2. Authority stays on Fly; the box asks over WireGuard
`GET /edge/route?host=` → `{route:{slug,podId,ownerId,previewPublic,previewAppAuth,status,origin,badge}}`
| `{redirect}` | `{none}`; `POST /edge/token {token}` → verified bridge token (+ `renewed`, the 1-hour
successor, when < 30 min are left) | null. Bearer = `<box>.<HMAC(BETTER_AUTH_SECRET, "podway-edge:<box>")>`
(no new Fly secret; printed by `edgeToken()`), and every answer is restricted to pods whose
`pods.provider` is that box. Not source-IP auth: pods are masqueraded to the box's wg address, so a pod
could otherwise impersonate its box.
- Rejected: the secret on boxes (a box compromise would mint terminal tokens for EVERY pod on EVERY
  box); DB credentials on boxes; per-box signing keys (changes minting in web + verify paths for
  nothing the RPC does not already give).
- Cost: a cache miss is one fra↔box round trip (~150 ms from Phoenix, keep-alive). Routes cached 10 s
  (2 s while a pod is not running, so a waking pod is seen soon); tokens until expiry (≤ 5 min); a
  custom host primes its preview name. Fly gateway down → cached routes keep serving for 10 min, then
  503s (today: everything is down).
- The pod address in the answer is the gateway's cached Incus IP, so the edge needs no Incus access and
  runs as an unprivileged DynamicUser.
- Preview auth on the edge reads only the host-only `pw_preview` cookie; an app's own `Authorization`
  header is never sent to Fly.

### E3. DNS: one A record per pod on a live box; wildcard stays Fly
`PODWAY_EDGE_BOXES="incus-phx=216.106.184.218[,incus=5.9.115.219]"` + `PODWAY_EDGE_DNS_ZONE_ID` +
`PODWAY_EDGE_DNS_TOKEN` on the gateway. Every 60 s `syncEdgeDns` makes `<slug>.podway.site A <box ip>`
(TTL 60, DNS only, comment `podway-edge`) for each pod on a listed box, fixes moved pods, deletes the
rest of ITS records (only records with its comment are touched). Launch, move (pod-move.sh), delete and
rollback are all the same idempotent pass — no hooks in lifecycle code.
- A specific record beats the wildcard, so the wildcard (→ Fly) is the permanent fallback.
- Rejected: `<slug>.<box>.podway.site` (URLs change on a move, breaks bookmarks and custom-domain
  targets); GeoDNS / load balancer (paid, and the box is fixed per pod anyway).
- **Limit:** podway.site is a Free zone created 2026-09 → 200 records. 39 Phoenix pods today; both
  boxes = 101. Upgrade path at ~150: point the wildcard at the biggest edge box and keep records only for
  the others (or Pro). A pod with an A record and no AAAA has no IPv6 (the wildcard no longer applies
  to that name); Phoenix has no IPv6 anyway.
- Move window: TTL 60 s + sync 60 s ≈ the move tool's own ~63 s downtime; the old box's edge answers
  "No pod here" for a resolver that still has the old IP. Add an edge→Fly fallback proxy if that shows.

### E4. TLS — one certificate per pod name, and a gate before any name moves
- **Not a `*.podway.site` wildcard.** Its DNS-01 name `_acme-challenge.podway.site` is a CNAME to Fly's
  DNS (Fly's own wildcard for the fallback). Cloudflare accepted Caddy's TXT next to that CNAME, but
  Caddy's propagation check follows the CNAME and timed out; the first cut-over (2026-12-14) served
  ~10 min of TLS errors until a retry got the cert, and was rolled back. Sharing that name would also
  race Fly's renewals. So Caddy issues **per pod name via DNS-01** (`_acme-challenge.<slug>.podway.site`
  is free; `tls { dns cloudflare; resolvers 1.1.1.1 8.8.8.8; on_demand }`, ~10 s). Because it is DNS-01,
  a pod's cert exists BEFORE its name points at the box.
- **Gate (`syncEdgeDns` probe):** every pass the gateway handshakes with the box as a visitor of
  `<slug>.podway.site` would (SNI = name, IP = box) and publishes the name only if the served cert is
  publicly trusted (staging/self-signed fail), matches the name and has ≥ 7 days left; a published name
  that fails is deleted (back to Fly within TTL). The first probe also makes Caddy issue that name's
  cert, so a flip moves each pod one pass after its cert exists — never before.
- Token: Cloudflare token scoped to **podway.site DNS:Edit only** on each box. A box compromise could
  rewrite preview DNS — less than the root it already has over its own pods; podway.site carries no
  app cookies.
- Issuers: Let's Encrypt first, **ZeroSSL (ACME + EAB) as fallback**, same per-name DNS-01 solver. LE
  allows ~50 NEW certs per registered domain per week (renewals exempt); Phoenix hit it on 2026-12-17
  (429 rateLimited, 4 pods held on Fly by the gate). ZeroSSL's ACME has no such per-domain cap; its chain
  (ZeroSSL ECC DV SSL CA 3 → USERTrust) is publicly trusted, so the gate accepts it (verified live).
  EAB credentials (one ZeroSSL account, email ops@podway.io) live only in `/etc/podway-edge/caddy.env`.
  A Public Suffix List entry for podway.site would still lift LE's cap and strengthen cookie isolation.
- Custom domains: Caddy `on_demand` with `ask http://127.0.0.1:8090/edge/tls-ask`, which says yes only
  for a host the authority routes to a pod on this box (no abuse-driven issuance).

### E5. Custom domains: follow the pod via `<slug>.podway.site`
New scheme: the owner CNAMEs `app.acme.com → <slug>.podway.site`. That name follows the pod (A record on
an edge box, wildcard → Fly otherwise), so a custom domain needs no per-box action and survives moves.
Fly's cert for it keeps working while it resolves to Fly; on the box Caddy issues on demand.
- **Legacy (27 active today: 21 subdomains via `cname.podway.site`, 6 apex A → Fly anycast)** stay on
  Fly, unchanged and unbroken: the Fly gateway keeps proxying them over WireGuard. Migration = ask each
  owner to change the CNAME to `<slug>.podway.site` (verification accepts both). Apex domains can only
  move with CNAME flattening (e.g. Cloudflare) — otherwise they stay on Fly.
- Needs (phase 3, web + gateway deploy): `CustomDomainService` accepts `<slug>.podway.site` as a valid
  target; the wizard shows it; the domain poller stops expecting a Fly cert once the domain resolves to
  an edge box.

### E6. Exposure, limits, failure, logging
- UFW opens 80/443/tcp only (box IPs were already public for SSH + WG). Caddy and the edge run as
  DynamicUsers with `ProtectSystem=strict`, 1 GB memory caps.
- DDoS / abuse lever: flip a pod's record (or all) to Cloudflare-proxied — the box's LE certs are valid
  for "Full (strict)", nothing else changes (CF Free limits: 100 MB uploads, 100 s idle). No in-process
  rate limit yet (the Fly gateway has none either).
- Box down → its pods are down anyway (same as today). Edge/Caddy crash → systemd restarts in 2 s.
  Edge up but broken → rollback = drop the box from `PODWAY_EDGE_BOXES`; automatic withdrawal on a
  failing health probe is a later task.
- Logs: journald (`podway-edge`, `podway-caddy`); Caddy access logs off.

### E7. Cost / benefit
- Fly: removes the visitor-facing ~70% of gateway egress ≈ $8–9 of ~$13 per 30 days at both boxes on
  the edge (Phoenix alone: its share, ~60% of the sampled bytes). Box bandwidth: included in both
  servers' plans (confirm Phoenix's GTHost quota before cut-over).
- Latency (3.7 MB asset): US visitor next to Phoenix 0.9–2.0 s via Fly → 0.13–0.4 s direct. **EU visitor
  of a Phoenix pod gets slower large downloads** (DE → Phoenix direct 1.55 s vs 0.67 s via Fly, whose
  fra↔Phoenix WG link has a warm window); first byte is equal (~0.45 s). CF-proxied records would fix
  that if it matters.
- Effort: done here ≈ 1 day; phase 3 (custom-domain target + wizard, health withdrawal, cut-over) ≈ 1–2 d.

## Risks / Trade-offs
- A bug in edge mode affects only pods on boxes in `PODWAY_EDGE_BOXES`; rollback ≤ 2 min.
- The 200-record limit (E3) — watch it.
- Fly gateway becomes a hard dependency for cache misses of box previews (it already is for all).
- Per-host ACME without the DNS token (E4).

## Rollback
Per box: remove it from `PODWAY_EDGE_BOXES` (gateway secret) → sync deletes its records → wildcard →
Fly. Box: `systemctl disable --now podway-edge podway-caddy`, `ufw delete allow 80/tcp` / `443/tcp`.
Code: inert without a box token and without `PODWAY_EDGE_DNS_*`.
