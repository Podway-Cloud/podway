import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { wilsonInterval } from "../lib/landing-experiment-store";

const rootPage = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
const migration = readFileSync(
  new URL("../../../packages/db/drizzle/0033_expand_landing_variants.sql", import.meta.url),
  "utf8",
);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("A/B/C delivery and admin diagnostics", () => {
  it("runs a MEASURED A/B/C with agent-computer at 100% by default (owner, 2026-11-10)", async () => {
    vi.stubEnv("PODWAY_LANDING_EXPERIMENT_MODE", "");
    vi.resetModules();
    const config = await import("../lib/landing-experiment-config");
    const active = config.ACTIVE_LANDING_EXPERIMENT;
    expect(active.id).toBe("landing-computer-default-2026-11");
    expect(active.deliveryMode).toBe("measured"); // each visitor SEES their assigned arm
    expect(active.allocation).toEqual({ "agent-computer": 100, business: 0, selfhost: 0 });
    // A new cookie, so visitors pinned to "business" by the old 90-day cookie get the new default.
    expect(active.cookie.variant).toBe("pb_landing_computer_default_variant");
    expect(active.crawlerVariant).toBe("agent-computer");
    expect(config.BUSINESS_ABC_LANDING.deliveryMode).toBe("historical");
    expect(config.landingPreviewPath("business")).toBe("/business");
    expect(config.COMPUTER_VS_SELFHOST_LANDING.deliveryMode).toBe("historical");
    expect(config.AGENT_COMPUTER_LANDING.deliveryMode).toBe("historical");
    expect(config.AGENT_COMPUTER_LANDING_TAXONOMY_2026_08.deliveryMode).toBe("historical");
    expect(config.AGENT_COMPUTER_LANDING_TAXONOMY_2026_08.id).toBe(
      "landing-agent-computer-2026-08-taxonomy",
    );
    expect(config.AGENT_COMPUTER_LANDING_2026_08.deliveryMode).toBe("historical");

    // The dormant August A/B/C definition is retained and STILL honours the abc switch,
    // so a future measured test can be re-activated cleanly.
    vi.stubEnv("PODWAY_LANDING_EXPERIMENT_MODE", "abc");
    vi.resetModules();
    const c2 = await import("../lib/landing-experiment-config");
    expect(c2.AUGUST_LANDING_EXPERIMENT.deliveryMode).toBe("measured");
    expect(c2.AUGUST_LANDING_EXPERIMENT.allocation).toEqual({
      outcomes: 34,
      "agent-computer": 33,
      "agent-home": 33,
    });
  });

  it("renders all semantic variants without a binary root ternary", () => {
    expect(rootPage).toContain('variant === "business"');
    expect(rootPage).toContain('variant === "selfhost"');
    expect(rootPage).toContain('variant === "agent-home"');
    expect(rootPage).toContain('variant === "agent-computer"');
    expect(rootPage).toContain('deliveryMode === "measured"');
  });

  it("computes bounded Wilson intervals and preserves the zero-data state", () => {
    expect(wilsonInterval(0, 0)).toBeNull();
    const bounds = wilsonInterval(10, 100);
    expect(bounds?.[0]).toBeGreaterThan(0);
    expect(bounds?.[0]).toBeLessThan(0.1);
    expect(bounds?.[1]).toBeGreaterThan(0.1);
    expect(bounds?.[1]).toBeLessThan(1);
  });

  it("expands every persisted variant constraint without rewriting experiment rows", () => {
    expect(migration.match(/agent-home/g)?.length).toBe(5);
    expect(migration).toContain("landing_runs_pin_check");
    expect(migration).toContain("landing_assignments_variant_check");
    expect(migration).toContain("landing_events_variant_check");
    expect(migration).toContain("landing_audit_pin_check");
    expect(migration).not.toMatch(/UPDATE\s+"landing_experiment_/i);
  });
});
