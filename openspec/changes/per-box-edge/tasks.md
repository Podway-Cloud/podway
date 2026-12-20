## 1. Phase 0 — measure (done 2026-12-14)
- [x] 1.1 Fly Prometheus per app/region/device; box-side wg0 capture per pod and port (2 × 10 min); names from prod DB

## 2. Phase 2 — build behind the flag (done 2026-12-14)
- [x] 2.1 `GatewayServer` edge mode: no sweeps, no terminals/relay, async handshake + sliding cookie via `checkToken`, loopback-proxy client IP
- [x] 2.2 Fly authority `/edge/route`, `/edge/token` (per-box derived bearer, own-box pods only) wired in `main.ts`
- [x] 2.3 `edgeClient` (box side, caches, stale-if-error, TLS ask) + `edge-main.ts` bundle
- [x] 2.4 `syncEdgeDns` + gateway timer behind `PODWAY_EDGE_BOXES` / `PODWAY_EDGE_DNS_ZONE_ID` / `PODWAY_EDGE_DNS_TOKEN`
- [x] 2.5 `scripts/incus/box/podway-edge/install.sh` (Node + Caddy w/ Cloudflare DNS, units, UFW 80/443)
- [x] 2.6 Tests: edge.test.ts (authority + real edge end-to-end), edge-dns.test.ts
- [x] 2.7 Scratch proof on Phoenix (scratch container, real handler with a stub pod table + throwaway secret over `ssh -R`, real sync in podway.site): HTTPS on-demand cert, public + badge, owner-only redirect, handshake → cookie → page, foreign-pod cookie 401, custom domain `*.podway.io` CNAME → slug name, app websocket echo, start wait (11.3 s for a 10 s start), 3.7 MB timings. All scratch records, container, ports and services removed after.

## 3. Phase 3 — before the first cut-over (🔴 owner)
- [ ] 3.1 🔴 Owner: Cloudflare token scoped to podway.site DNS:Edit; set as Fly secret `PODWAY_EDGE_DNS_TOKEN` (+ `PODWAY_EDGE_DNS_ZONE_ID=138c2d311acf8665af369a69bf20a3d4`), and on each box as `CF_DNS_TOKEN` at install
- [ ] 3.2 🔴 Deploy gateway (authority endpoints + sync; inert while `PODWAY_EDGE_BOXES` is empty)
- [ ] 3.3 Install on Phoenix with the real `edgeToken(secret,"incus-phx")`; check `/edge/route` from the box answers its pods only
- [ ] 3.4 Canary: `PODWAY_EDGE_BOXES=incus-phx=…` while the sync is limited to ONE test pod (add a `PODWAY_EDGE_ONLY_PODS` allowlist or use a test pod on Phoenix) → verify owner-only, public, badge, cockpit iframe, HMR
- [ ] 3.5 🔴 Owner yes per box → full Phoenix, later box 1 (`incus=5.9.115.219`)
- [ ] 3.6 Custom domains: accept `<slug>.podway.site` as CNAME target (service + wizard), poller skips Fly cert for edge-routed domains; email legacy owners (27) to switch
- [x] 3.7 Cert gate in the sync: publish a name only while the box serves a trusted, non-expiring cert for it; withdraw on failure (after the 2026-12-14 TLS incident). Per-name DNS-01 certs instead of the wildcard (Fly owns `_acme-challenge.podway.site`)
- [x] 3.9 ZeroSSL fallback issuer (LE weekly limit hit 2026-12-17); proven on Phoenix
- [ ] 3.8 Record budget: switch the wildcard to the largest edge box when records reach ~150

## 4. Relay tunnel on the edge (E8)
- [x] 4.1 Relay tunnel on the edge (E8): control-link splice, relay ↔ edge link, `/edge/relay`, relay 0.2.11 edge links; scratch proof on Phoenix (10 MB through a scratch pod's SOCKS proxy: Fly-role router 0 bytes, edge 10.5 MB; fallback run: the reverse)
- [ ] 4.2 🔴 Deploy gateway; reinstall each box edge with `CONTROL_LISTEN=<wg ip>:8091`; set `PODWAY_EDGE_TUNNEL`; publish relay 0.2.11; owner updates the NAS relay
