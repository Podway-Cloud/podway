import { describe, it, expect } from "vitest";
import { AgentServer } from "../src/server.js";

// CI 2026-11-05: "process.exit unexpectedly called" — the watchdog's 250 ms restart timer outlived close().
describe("watchdog restart timer", () => {
  it("close() cancels a pending restart exit", async () => {
    let exits = 0;
    const server = new AgentServer({
      sessionName: `pbwd_${Date.now()}`,
      bootCommand: "bash --norc",
      host: "127.0.0.1",
      port: 0,
      exitForRestart: () => { exits++; },
    });
    const s = server as unknown as { session: { isAlive: boolean; sessionName: string }; watchdog(): Promise<void> };
    s.session = { isAlive: false, sessionName: "dead", killSession: () => undefined, kill: () => undefined } as never;
    await s.watchdog();
    await server.close();
    await new Promise((r) => setTimeout(r, 400));
    expect(exits).toBe(0);
  });
});
