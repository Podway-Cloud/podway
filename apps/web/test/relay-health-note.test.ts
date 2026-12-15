import { describe, it, expect, vi } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RELAY_LATEST_VERSION, type RelayHealth } from "@podway/shared/relay-health";

vi.stubGlobal("React", React); // the test transform compiles JSX with the classic runtime
const { RelayHealthNote } = await import("@/components/relay-health-note");

const health = (over: Partial<RelayHealth> = {}): RelayHealth => ({
  version: RELAY_LATEST_VERSION, rssMb: 80, uptimeSec: 60, restarts: 0, lastExitReason: null, at: new Date().toISOString(), ...over,
});
const render = (h: RelayHealth | null, flagsOnly = false) => renderToStaticMarkup(React.createElement(RelayHealthNote, { health: h, flagsOnly }));

describe("relay health note (owner's relay card + cockpit row)", () => {
  it("a healthy, current relay: version and memory, no flags", () => {
    const html = render(health());
    expect(html).toContain(`v${RELAY_LATEST_VERSION} · 80 MB`);
    expect(html).not.toContain("data-flag");
    expect(render(health(), true)).not.toContain("MB");
  });

  it("flags memory above 250 MB", () => {
    const html = render(health({ rssMb: 280 }), true);
    expect(html).toContain('data-flag="memory-high"');
    expect(html).toContain("Memory high (280 MB");
  });

  it("flags an outdated relay, and one that sends no report (< 0.2.8), with the update command", () => {
    for (const h of [health({ version: "0.2.7" }), null]) {
      const html = render(h, true);
      expect(html).toContain('data-flag="outdated"');
      expect(html).toContain("npm i -g @podway/relay@latest");
    }
  });

  it("shows restarts and the last exit reason", () => {
    expect(render(health({ restarts: 3, lastExitReason: "no gateway link for 5 min" }))).toContain("restarted 3× (last: no gateway link for 5 min)");
  });
});
