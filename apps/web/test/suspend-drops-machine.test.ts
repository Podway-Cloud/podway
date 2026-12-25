import { expect, it } from "vitest";
import { suspendDropsMachine } from "../lib/pod-copy";

it("the '3 days' sentence needs the switch, and never shows on self-host", () => {
  expect(suspendDropsMachine({}, false)).toBe(false);
  expect(suspendDropsMachine({ PODWAY_DROP_SUSPENDED: "0" }, false)).toBe(false);
  expect(suspendDropsMachine({ PODWAY_DROP_SUSPENDED: "1" }, true)).toBe(false);
  expect(suspendDropsMachine({ PODWAY_DROP_SUSPENDED: "1" }, false)).toBe(true);
});
