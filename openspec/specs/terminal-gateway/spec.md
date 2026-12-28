# terminal-gateway Specification

## Purpose
Is the control-plane gateway between the browser terminal and a pod: it accepts only authenticated connections, authorizes them by pod ownership, and proxies the terminal bidirectionally. Pods run 24/7 and suspend/resume are explicit user actions — the gateway never auto-suspends a pod on idleness and never auto-wakes a suspended pod on connect (it refuses the connection until the owner resumes). It never handles user credentials.
## Requirements
### Requirement: The owner's relay connects outbound to the gateway

The gateway SHALL accept a relay connection initiated BY the owner's machine, requiring no inbound
port, tunnel, or third-party service on their side. This is what lets a relay run behind a home router
or a corporate firewall without the owner configuring anything.

The connection SHALL be authenticated by a single-use pairing code presented at connect time rather
than by a browser session, because the relay is a command-line program on someone's machine. A
connection presenting no code SHALL be refused, and one presenting an unusable code SHALL be closed
rather than left open holding a socket.

The gateway SHALL greet an accepted relay BEFORE sending it any work, so a relay reconnecting with
queued requests can tell a job from a handshake. Work queued while the owner's machine was unavailable
SHALL be delivered once it connects.

Shutting the gateway down SHALL NOT wait indefinitely on connected relays: a single unresponsive one
must not block the process from stopping.

#### Scenario: A relay reconnects with work waiting

- **WHEN** a relay pairs and requests are already queued for that owner
- **THEN** it SHALL receive the greeting first, then the queued work

#### Scenario: An unusable pairing code

- **WHEN** a relay connects with a code that is unknown or already spent
- **THEN** the connection SHALL be closed rather than kept open

### Requirement: The gateway maintains a control socket to each running pod

The gateway SHALL open and hold one control WebSocket per running pod, reconciled as pods start and
stop: opening for pods newly running, closing for pods that stopped, and leaving a healthy connection
untouched rather than tearing it down and rebuilding it each pass. A connection that fails to open, or
drops, SHALL be retried on the next pass.

Over these sockets the gateway SHALL record the fetch outcomes a pod drains and push back the fleet's
current plan, sending the plan to a pod as soon as it connects rather than making it wait for the next
tick. The plan pushed over the socket SHALL be the same one the HTTP exchange pushes — computed once,
so the two transports cannot disagree.

The gateway SHALL confirm a connection is a real control socket before using it — the pod-agent
announces a control socket explicitly, and the gateway SHALL keep the connection only on seeing that.
A pod-agent too old to route the control path answers on its terminal handler instead; the gateway
SHALL reject such a connection rather than treat a terminal as a control link, and SHALL back off from
re-dialling a pod that keeps failing to confirm.

Dialling a pod SHALL time out rather than hang on an unreachable address, the reconcile pass SHALL be
robust to a pod leaving the running set while its connection is still being established, and overlapping
sweeps SHALL be prevented — a slow provider must not stack passes that wedge the loop.

This path SHALL be additive: when no fetch-memory sink is configured the gateway SHALL behave exactly
as it did without it, so the terminal and preview paths cannot be affected by it.

#### Scenario: A pod stops running

- **WHEN** a pod that had a control socket is no longer running
- **THEN** the gateway SHALL close that socket and stop tracking the pod

#### Scenario: A pod that was already connected

- **WHEN** the reconcile pass runs and a pod already has a healthy control socket
- **THEN** that socket SHALL be left open rather than replaced

#### Scenario: A pod too old to support the control socket

- **WHEN** the gateway dials the control path on a pod whose agent does not route it
- **THEN** the gateway SHALL reject the connection, keep no control socket to that pod, and fall back to
  the HTTP exchange

### Requirement: Authenticated connections only

The gateway SHALL require a valid Podway session to open a terminal connection. Connections
without a valid session SHALL be refused before any proxying to `pod-agent`.

#### Scenario: Unauthenticated connection refused

- **WHEN** a client attempts to connect without a valid session
- **THEN** the gateway SHALL reject the connection and SHALL NOT open any connection to
  `pod-agent`

#### Scenario: Valid session resolves the user

- **WHEN** a client connects with a valid session
- **THEN** the gateway SHALL resolve it to the owning user id for authorization

### Requirement: Ownership authorization

A connection SHALL be permitted only for a pod the authenticated user owns. Requests for a pod
the user does not own SHALL be refused as not-found (no existence leak).

#### Scenario: Owner permitted

- **WHEN** an authenticated user connects to a pod they own
- **THEN** the gateway SHALL proceed to proxy that pod's terminal

#### Scenario: Cross-owner refused

- **WHEN** an authenticated user connects to a pod owned by someone else
- **THEN** the gateway SHALL refuse the connection as not-found and SHALL NOT reach `pod-agent`

### Requirement: No auto-wake on connect

Suspend and resume are explicit user actions. A connection attempt SHALL NOT wake a suspended pod;
the gateway SHALL refuse the connection until the owner explicitly resumes the pod. If a start is
already in flight (the owner has resumed, or the pod is still provisioning), the gateway SHALL wait
for it to become running and then proxy.

#### Scenario: Suspended pod is refused, not woken

- **WHEN** an authorized connection targets a suspended pod
- **THEN** the gateway SHALL refuse the connection (directing the user to resume) and SHALL NOT wake
  the pod

#### Scenario: In-flight start is awaited

- **WHEN** an authorized connection targets a pod that is already starting (resuming or provisioning)
- **THEN** the gateway SHALL wait until the pod is running and then proxy its terminal

### Requirement: Bidirectional terminal proxy

Once authorized, the gateway SHALL proxy the WebSocket bidirectionally between the browser and the
pod's `pod-agent`, preserving the wire protocol frames in both directions.

#### Scenario: Terminal round-trip

- **WHEN** an authorized client sends input through the gateway
- **THEN** the input SHALL reach `pod-agent` and the resulting output SHALL stream back to the
  client unchanged

#### Scenario: Upstream close ends the client connection

- **WHEN** the `pod-agent` connection closes
- **THEN** the gateway SHALL close the client connection cleanly

### Requirement: Previews survive a stalled Incus API

The gateway SHALL resolve a pod's address (preview, custom domain, terminal) from a short-lived cache
(15 s). Past that TTL a known address SHALL still answer at once while ONE background refresh per pod
asks Incus; only a pod with no known address waits for Incus. A refresh that finds no address drops the
cached one. A gateway watchdog SHALL probe Incus (`GET /1.0`, 10 s deadline) every minute
(`PODWAY_INCUS_WATCHDOG_MS`, 0 = off); each failure gives the Incus client a fresh connection pool
(in-flight calls are left alone). Five failures in a row in a process that has reached Incus before
SHALL send one ops alert and exit the process so Fly restarts the machine; the same run in a process
that never reached Incus (box or tunnel down) SHALL alert once and keep running. Ops alert sends time
out after 10 s so a hung alert cannot stall its caller. (Incident 2026-12-11: every Incus call hung
30 s for ~20 min, all previews and custom domains went dark, nothing alerted, a manual restart fixed it.)

#### Scenario: Incus hangs while the pod is fine

- **WHEN** a pod's address was resolved before and Incus now never answers
- **THEN** preview requests SHALL keep reaching the pod at its last known address without waiting

#### Scenario: The gateway is wedged on Incus

- **WHEN** the watchdog probe fails 5 times in a row after an earlier success in this process
- **THEN** the gateway SHALL send one ops alert and exit non-zero so Fly restarts it

### Requirement: A dropped preview connection frees its pod socket

When either side of a proxied preview connection (HTTP response, badge-buffered page, or raw upgrade
pipe) closes, errors or resets before the exchange finishes, the gateway SHALL destroy the other side
at once. (Incident 2026-12-14: pod sockets left unread after the browser left held ~100 KB each in
Recv-Q until TCP memory passed the kernel's pressure mark and every preview slowed to ~35 KB/s.)

A browser that leaves before the pod is asked SHALL end the request there: the pod SHALL NOT be asked, and
the gateway SHALL keep running.

#### Scenario: Browser leaves mid-download

- **WHEN** the client closes while the pod is still sending a response
- **THEN** the gateway SHALL destroy its connection to the pod

### Requirement: No credential handling

The gateway SHALL proxy only the terminal byte stream and SHALL NOT read, store, or transmit model
credentials.

#### Scenario: Credentials never touched

- **WHEN** the gateway proxies a terminal
- **THEN** it SHALL not access the pod's model-auth credentials in any way

### Requirement: A box edge serves its own pods' previews without Fly in the data path

An Incus box MAY run the gateway's preview proxy in edge mode behind a TLS terminator on the box. It
SHALL serve `<slug>.<preview base>` and custom domains only for pods on THAT box, with the same access
rules, handshake, sliding preview session, start wait, badge, framing and forwarded headers as the Fly
gateway; terminals, relays and background sweeps SHALL stay on the Fly gateway. The box SHALL hold no
database credential and no `BETTER_AUTH_SECRET`: it asks the Fly gateway (`/edge/route`, `/edge/token`)
with a bearer derived per box from the secret, and the gateway SHALL answer only about pods whose
provider is that box. A pod's name SHALL resolve to its box only while the box is listed in
`PODWAY_EDGE_BOXES` (an A record kept by the gateway's DNS sync, touching only records it created);
otherwise the `*.<preview base>` wildcard keeps routing it to the Fly gateway. Only running, waking and provisioning pods get a
record (Fly answers for the rest). The zone has a record limit (200 on Cloudflare's Free plan, which also holds the
certificates' short-lived TXT records), so a pass SHALL delete before it creates and SHALL stop creating at a budget
(180, `PODWAY_EDGE_DNS_BUDGET`), box edge names first; a pod over it stays on Fly. The sync SHALL publish a pod's name only while the box serves, for that name, a publicly trusted certificate valid for 7+ more days (checked by a TLS handshake every pass), and SHALL delete a published name that fails the check. The edge SHALL request a
certificate for a custom domain only when the authority routes that host to a pod on the box.

#### Scenario: A box only learns about its own pods
- **WHEN** the Phoenix edge asks for the route of a pod on box 1, or presents a token for one
- **THEN** the gateway SHALL answer as if the pod did not exist

#### Scenario: Owner-only preview on the box
- **WHEN** a signed-out browser opens an owner-only preview served by a box edge
- **THEN** it SHALL be redirected to the app's preview-auth, and after the handshake its `pw_preview` cookie SHALL be accepted only for that pod

#### Scenario: No name moves to a box without a good certificate
- **WHEN** a box is listed but serves no certificate, a staging one, or one about to expire for a pod's name
- **THEN** that name SHALL keep (or get back) no A record and stay on the Fly gateway

#### Scenario: Rollback
- **WHEN** a box is removed from `PODWAY_EDGE_BOXES`
- **THEN** the next DNS sync SHALL delete that box's records and its pods SHALL be served by the Fly gateway again

### Requirement: A box edge carries its pods' relay tunnel bytes, with Fly as the authority and fallback

For a box listed in `PODWAY_EDGE_TUNNEL` (`<box>=<WireGuard ip:port>`), the Fly gateway SHALL dial a pod's
control link through that box's edge (authenticated with the box's edge bearer, on the WireGuard address
only), falling back to a direct dial when the edge is unreachable. The edge SHALL pass every control frame
through unchanged, except that a pod's `tunnel-open` SHALL be served on the box when the owner's relay has
a live link to that edge; that stream's bytes SHALL then go relay ↔ box ↔ pod only. Otherwise the stream
SHALL be served by the Fly gateway as before. The relay link to the edge (`edge-<box>.<preview base>/relay-tunnel`,
listed to the relay in `relay-hello` `edges`) SHALL be accepted only for a reconnect token the Fly gateway
validates (`/edge/relay`), re-checked periodically. The edge SHALL apply the same tunnel guards (SSRF
refusal, per-pod and per-owner concurrency, per-domain rate) with its own stream ids; limits then apply per box.

#### Scenario: A relay linked to the edge
- **WHEN** a pod on an edge box opens a tunnel stream and its owner's relay (0.2.11+) is linked to that edge
- **THEN** the stream SHALL be served by the edge and the Fly gateway SHALL carry none of its bytes

#### Scenario: An older relay, or no edge link
- **WHEN** the owner's relay has no link to that edge (an older relay, a refused token, the link down)
- **THEN** the stream SHALL be served by the Fly gateway exactly as before

#### Scenario: Edge unreachable
- **WHEN** the Fly gateway cannot dial the pod's control link through the edge
- **THEN** it SHALL dial the pod directly
