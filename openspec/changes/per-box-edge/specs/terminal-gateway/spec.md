## ADDED Requirements

### Requirement: A box edge serves its own pods' previews without Fly in the data path

An Incus box MAY run the gateway's preview proxy in edge mode behind a TLS terminator on the box. It
SHALL serve `<slug>.<preview base>` and custom domains only for pods on THAT box, with the same access
rules, handshake, sliding preview session, start wait, badge, framing and forwarded headers as the Fly
gateway; terminals, relays and background sweeps SHALL stay on the Fly gateway. The box SHALL hold no
database credential and no `BETTER_AUTH_SECRET`: it asks the Fly gateway (`/edge/route`, `/edge/token`)
with a bearer derived per box from the secret, and the gateway SHALL answer only about pods whose
provider is that box. A pod's name SHALL resolve to its box only while the box is listed in
`PODWAY_EDGE_BOXES` (an A record kept by the gateway's DNS sync, touching only records it created);
otherwise the `*.<preview base>` wildcard keeps routing it to the Fly gateway. The sync SHALL publish a pod's name only while the box serves, for that name, a publicly trusted certificate valid for 7+ more days (checked by a TLS handshake every pass), and SHALL delete a published name that fails the check. The edge SHALL request a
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
