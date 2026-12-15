import { describe, it, expect } from "vitest";
import { formatDeliveryTurn, formatReminderTurn, WAKE_MAX } from "../src/agent-messaging.js";

const msg = (fromPod: string, id = "m1") => ({
  id,
  fromPod,
  body: "hello",
  createdAt: "2026-09-06T00:00:00.000Z",
});

/**
 * The wake is ONE short line since 2026-11-12: a ~1,000-char framed turn wrapped, folded or got cut off in
 * the agent's box and piled up unsent. It still names the sender the way the owner does (never the slug when
 * a name exists), and since it is typed inside a double-quoted shell context, a name never carries shell
 * metacharacters into it. The guidance it used to carry lives in the runtime rules + `podway msg inbox`.
 */
describe("delivery wake line", () => {
  it("is one short line that names the command, never the body", () => {
    const t = formatDeliveryTurn([msg("p1")], new Map([["p1", "crawler"]]));
    expect(t).toBe("[podway] 1 new message from crawler: podway msg inbox");
    expect(t.length).toBeLessThanOrEqual(WAKE_MAX);
    expect(t).not.toContain("hello");
  });

  it("uses the owner's name for the pod, the slug only without one", () => {
    expect(formatDeliveryTurn([msg("nursing-gull-2e54")], new Map([["nursing-gull-2e54", "makore.app prod"]]))).toContain("from makore.app prod:");
    for (const names of [undefined, new Map([["nursing-gull-2e54", null]])]) {
      expect(formatDeliveryTurn([msg("nursing-gull-2e54")], names as never)).toContain("from nursing-gull-2e54:");
    }
    expect(formatDeliveryTurn([msg("p1")], new Map([["p1", "$$$"]]))).toContain("from p1:");
  });

  it("STRIPS shell metacharacters from a name — this string is shell-executed", () => {
    const t = formatDeliveryTurn([msg("p1")], new Map([["p1", 'ev"il $(whoami) `id` \'x\' ${HOME}']]));
    for (const ch of ['"', "$", "`", "'", "(", ")", "{", "}"]) expect(t, t).not.toContain(ch);
  });

  it("several senders or a long name fall back to 'your pods', still one short line", () => {
    expect(formatDeliveryTurn([msg("a", "1"), msg("b", "2")])).toBe("[podway] 2 new messages from your pods: podway msg inbox");
    const long = formatDeliveryTurn([msg("p1")], new Map([["p1", "x".repeat(60)]]));
    expect(long).toBe("[podway] 1 new message from your pods: podway msg inbox");
  });

  it("still calls a system notice 'podway', not a pod", () => {
    expect(formatDeliveryTurn([msg("podway")])).toBe("[podway] 1 new message from podway: podway msg inbox");
  });

  it("the reminder is one short line with the count", () => {
    expect(formatReminderTurn(3, 7200)).toBe("[podway] 3 messages still open: podway msg inbox");
  });
});
