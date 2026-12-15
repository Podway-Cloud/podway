/** Plain test constants — NO workspace imports, so the Playwright config (loaded
 * via CJS) can import this without pulling in ESM-only packages. */
export const USERS = {
  admin: { email: "admin@podway.test", password: "test-password-123", name: "Admin" },
  approved: { email: "approved@podway.test", password: "test-password-123", name: "Approved" },
  // A never-before-seen account: sign-up is open (owner, 2026-11-02), so it goes straight in.
  newcomer: { email: "newcomer@podway.test", password: "test-password-123", name: "Newcomer" },
  // Dedicated to the non-payment safety-net e2e: that test suspends ALL of its owner's pods, so it
  // must not share an account with any other spec.
  billing: { email: "billing@podway.test", password: "test-password-123", name: "Billing" },
  // Dedicated to the RAM-budget e2e: it fills its own budget, so other specs' pods must not count.
  ramcap: { email: "ramcap@podway.test", password: "test-password-123", name: "RamCap" },
  // Dedicated to the passkey sign-in e2e: it adds and removes its own passkeys.
  passkey: { email: "passkey@podway.test", password: "test-password-123", name: "Passkey" },
  // Dedicated to the chat v2 e2e: it names pods "podway dev" / "podway GTM", which must be unique per owner.
  chat: { email: "chat@podway.test", password: "test-password-123", name: "Chat" },
  // The chat live-trial e2e: its own owner, so its 4 pods / 8 agents are the whole fleet.
  chatfix: { email: "chatfix@podway.test", password: "test-password-123", name: "Chat Fix" },
  // The chat v1-flow e2e: its own owner, so a retry can wipe its pods/channels without touching other specs.
  chatbasic: { email: "chatbasic@podway.test", password: "test-password-123", name: "Chat Basic" },
  // The shared-room e2e (#sail-club seed): its own owner, so its lookups never see another spec's channels.
  chatroom: { email: "chatroom@podway.test", password: "test-password-123", name: "Chat Room" },
  // The chat inbox e2e (variant C: For you / Progress / Agents' chat): its own owner.
  chatinbox: { email: "chatinbox@podway.test", password: "test-password-123", name: "Chat Inbox" },
  // Sign-in fix 3 (design C): stays at ZERO pods so it always sees the first-pod screen.
  firstpod: { email: "firstpod@podway.test", password: "test-password-123", name: "First Pod" },
  // Sign-in fix 3 (design A): signs in from a deep link and gets exactly one pod, no second tap.
  autostart: { email: "autostart@podway.test", password: "test-password-123", name: "Auto Start" },
  // The bulk-update e2e: its own owner, so its 4 behind pods are the whole fleet the button counts.
  bulkupd: { email: "bulkupd@podway.test", password: "test-password-123", name: "Bulk Update" },
  // The marketing CTA e2e: "ctapods" gets one pod ("Open dashboard"), "ctanopod" stays at zero ("Create your first pod").
  ctapods: { email: "ctapods@podway.test", password: "test-password-123", name: "CTA Pods" },
  ctanopod: { email: "ctanopod@podway.test", password: "test-password-123", name: "CTA No Pod" },
  // The QA UX batch e2e (qa-ux-batch.spec.ts): stays at ZERO pods (the Agents chat empty state).
  uxqa: { email: "uxqa@podway.test", password: "test-password-123", name: "UX QA" },
  // Add a card → the pod is created by itself (create-after-card.spec.ts).
  cardafter: { email: "cardafter@podway.test", password: "test-password-123", name: "Card After" },
} as const;

export const ADMIN_EMAILS = USERS.admin.email;

/**
 * Naming defaults only — NOT a connection string.
 *
 * There used to be a `url` getter here with hardcoded local-Postgres coordinates,
 * described as "fixed ephemeral-Postgres coordinates". It never matched reality: global-setup starts
 * `new PostgreSqlContainer(...)` with no fixed port binding, so testcontainers assigns a RANDOM host
 * port and its own credentials, and passes that real URL to the app as DATABASE_URL. Anything using
 * the constant therefore connected to a dead port — `ECONNREFUSED 127.0.0.1:54329`, which failed
 * cockpit.spec.ts's walkthrough test on every CI run and read as a mystery "e2e flake" (it blocked
 * PR #49, 2026-08-27).
 *
 * The getter is deliberately gone rather than corrected: no constant CAN name a random port. Tests
 * needing their own connection read `dbUrl` from `.e2e-state.json` (see helpers.ts).
 */
export const DB = {
  name: "podway_e2e",
};
