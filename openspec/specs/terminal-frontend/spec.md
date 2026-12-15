# terminal-frontend Specification

## Purpose
Provides the browser-based terminal that connects to a pod, renders its PTY input and output, and sends resizes over a protocol client that is testable in isolation. It opens URLs in full from a click or one tap (OSC 8 links first, then rejoined wrapped text), bridges the clipboard, stays usable on mobile, manages connection status with reconnection, and requires an authenticated session to view.
## Requirements
### Requirement: Connect and render a pod terminal

The frontend SHALL connect to the gateway over WebSocket for a given pod and render an interactive
terminal, sending keystrokes as protocol `input`, applying terminal output from `output` messages,
and sending `resize` on size changes.

#### Scenario: Input and output

- **WHEN** the user types in the terminal
- **THEN** the client SHALL send an `input` message, and incoming `output` messages SHALL be
  written to the terminal display

#### Scenario: Resize is sent

- **WHEN** the terminal viewport changes size
- **THEN** the client SHALL send a `resize` message with the new cols/rows

### Requirement: Protocol client is testable in isolation

The connection/protocol logic SHALL live in a framework-agnostic client with an injectable
WebSocket, so it is unit-tested without a browser.

#### Scenario: Handles protocol messages via a mock socket

- **WHEN** the client is driven with a mock WebSocket emitting `output`, `links`, and `status`
  frames
- **THEN** it SHALL surface each through its corresponding event without a real network

### Requirement: Links open from the terminal, whole, in one tap

URLs in the terminal SHALL open in full from a click (desktop) or ONE tap (touch), never as a
truncated piece. Sources, in order of trust:
1. **OSC 8 links** (the program marks the exact URL — Claude Code does for its sign-in link): the
   pod's tmux passes them through (`tmux -T hyperlinks`), xterm opens them directly (no confirm),
   and the frontend records each link's screen position so a tap on its text finds it.
2. **Plain-text URLs**, rejoined across soft-wrapped rows and TUI-drawn hard-wrapped rows — also
   when every row is indented (Claude's box: continuation rows at the URL's own indent). A URL
   whose box is cut off by a scroll arrow (`↓`) SHALL NOT be offered: its visible part opens a
   wrong page.
3. A tapped/clicked piece SHALL resolve to the longest KNOWN full URL containing it (OSC 8 links
   seen, plus `links` the pod reports).
A tap SHALL suppress the emulated mouse click so a link opens once. (Link chips were dropped on
2026-07-10 for in-terminal links; the sign-in-on-a-phone failure of 2026-10-22 — second tap, first
row only, "Missing client_id parameter" — is why this requirement exists.) Covered end to end by
`apps/web/e2e/terminal-links.spec.ts` on desktop Chromium, Android Chromium and iPhone WebKit.

#### Scenario: One tap on any row of Claude's sign-in URL on a phone

- **GIVEN** Claude's sign-in box drawn as indented, hard-wrapped rows on a phone-width terminal
- **WHEN** the user taps once on its third row
- **THEN** the complete URL SHALL open, exactly once

#### Scenario: A marked (OSC 8) link

- **WHEN** a program prints an OSC 8 link whose visible text is a label
- **THEN** a click or one tap on the label SHALL open the link's exact URL

### Requirement: Clipboard bridge

The frontend SHALL copy terminal selections/copies to the system clipboard via an OSC 52 handler,
and SHALL support pasting into the terminal.

#### Scenario: Copy reaches the clipboard

- **WHEN** the terminal emits an OSC 52 copy sequence
- **THEN** the frontend SHALL write that text to the browser clipboard

### Requirement: Mobile usability

On mobile the frontend SHALL provide a key bar for keys absent from touch keyboards (at least Esc,
Tab, Ctrl, arrows), keep the input line visible above the on-screen keyboard, and prevent the page
body from scrolling horizontally.

#### Scenario: Key bar sends control keys

- **WHEN** the user taps Esc / Tab / an arrow on the key bar
- **THEN** the corresponding sequence SHALL be sent to the terminal as input

#### Scenario: Page does not scroll horizontally

- **WHEN** the terminal is shown on a narrow viewport
- **THEN** the page body SHALL NOT scroll horizontally; the terminal manages its own overflow

#### Scenario: A sign-in button while an agent waits for sign-in

- **GIVEN** Claude's or Codex's complete sign-in link is ON SCREEN (an OSC 8 link or a pod `links` url)
- **THEN** a bar above the key bar SHALL offer Open (a real link to the exact url — works even when
  the agent's box cuts the url off), Copy and Dismiss; after Open it SHALL offer "Paste code"
- **AND** the bar SHALL go away once the link leaves the screen or is dismissed

#### Scenario: Terminal text as selectable text

- **WHEN** the user taps "Text" on the key bar
- **THEN** a sheet SHALL show recent output as plain, natively selectable text (soft-wrapped rows
  rejoined), every url a tappable link, with Copy all

#### Scenario: Scrolling back through history

- **GIVEN** the history lives in the pod's tmux (the browser joined an already-attached tmux client,
  so its own buffer holds only redraws)
- **WHEN** the user swipes down (touch) or wheels up (desktop)
- **THEN** the frontend SHALL send `scroll` so the pod scrolls tmux history, and SHALL show "Back to
  live" while scrolled back; typing or "Back to live" SHALL return to the live screen
- **AND** on a pod that never answers `scrolled` (an older image), it SHALL fall back to local scroll

### Requirement: Connection lifecycle and status

The frontend SHALL show connection status (connecting, connected, disconnected) and SHALL attempt
to reconnect on an unexpected drop, resuming the same pod session.

#### Scenario: Reconnect on drop

- **WHEN** the WebSocket drops unexpectedly
- **THEN** the client SHALL attempt to reconnect and, on success, resume streaming the session

### Requirement: Authenticated terminal page

The pod terminal page SHALL require an authenticated user; unauthenticated visitors SHALL be
redirected to sign-in.

#### Scenario: Unauthenticated visitor is redirected

- **WHEN** an unauthenticated user opens `/pods/[id]`
- **THEN** they SHALL be redirected to sign-in before any terminal connection is attempted

