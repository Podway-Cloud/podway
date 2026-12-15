import { describe, expect, it } from "vitest";
import { incusWatchdog, type IncusWatchdogDeps } from "../src/incus-watchdog.js";

function harness(probe: () => Promise<unknown>, extra: Partial<IncusWatchdogDeps> = {}) {
  const seen = { alerts: [] as string[], exits: 0, resets: 0 };
  const deps: IncusWatchdogDeps = {
    probe: () => probe(),
    reset: () => void seen.resets++,
    alert: async (t) => void seen.alerts.push(t),
    exit: () => void seen.exits++,
    log: () => undefined,
    timeoutMs: 50,
    failsToRestart: 3,
    ...extra,
  };
  return { tick: incusWatchdog(deps), seen };
}

describe("incus watchdog (2026-12-11 gateway wedge)", () => {
  it("a gateway that reached Incus and then hangs on it alerts once and exits for a restart", async () => {
    let hang = false;
    const { tick, seen } = harness(() => (hang ? new Promise(() => {}) : Promise.resolve({})));
    expect(await tick()).toBe("ok");
    hang = true; // a probe that NEVER settles, like the 30 s socket hangs
    expect(await tick()).toBe("failing");
    expect(await tick()).toBe("failing");
    expect(seen.exits).toBe(0);
    expect(await tick()).toBe("restart");
    expect(seen.exits).toBe(1);
    expect(seen.resets).toBe(3);
    expect(seen.alerts).toHaveLength(1);
    expect(seen.alerts[0]).toMatch(/restarting itself[\s\S]*What to do:/);
  });

  it("a gateway that never reached Incus (box down) alerts once and never exits, then says when it is back", async () => {
    let down = true;
    const { tick, seen } = harness(() => (down ? Promise.reject(new Error("ETIMEDOUT")) : Promise.resolve({})));
    for (let i = 0; i < 6; i++) await tick();
    expect(seen.exits).toBe(0);
    expect(seen.alerts).toHaveLength(1);
    expect(seen.alerts[0]).toMatch(/not reached Incus since it started/);
    down = false;
    expect(await tick()).toBe("ok");
    expect(seen.alerts[1]).toMatch(/reaches Incus again/);
  });

  it("a success in between resets the count", async () => {
    let n = 0;
    const { tick, seen } = harness(() => (++n % 3 === 0 ? Promise.resolve({}) : Promise.reject(new Error("x"))));
    for (let i = 0; i < 9; i++) await tick();
    expect(seen.exits).toBe(0);
    expect(seen.alerts).toHaveLength(0);
  });

  it("a second box (alertOnly) that is lost after working alerts once, names the box, and never exits", async () => {
    let hang = false;
    const { tick, seen } = harness(() => (hang ? new Promise(() => {}) : Promise.resolve({})), { alertOnly: true, box: "phx" });
    expect(await tick()).toBe("ok");
    hang = true;
    for (let i = 0; i < 6; i++) await tick();
    expect(seen.exits).toBe(0);
    expect(seen.alerts).toHaveLength(1);
    expect(seen.alerts[0]).toMatch(/Incus on box phx[\s\S]*Not restarting the gateway/);
    hang = false;
    expect(await tick()).toBe("ok");
    expect(seen.alerts[1]).toMatch(/reaches Incus on box phx again/);
  });
});
