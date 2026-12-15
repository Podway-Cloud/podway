import { relayHealthFlags, RELAY_MEMORY_HIGH_MB, type RelayHealth } from "@podway/shared/relay-health";

/**
 * What the owner's relay last reported about itself (relay 0.2.8+, once a minute): version, memory,
 * restarts. Flags the two things worth acting on — memory high (a small host heading for a hang) and an
 * outdated version — and says what to do. A relay older than 0.2.8 sends no report: that is "outdated".
 */
export function RelayHealthNote({ health, flagsOnly = false }: { health: RelayHealth | null; flagsOnly?: boolean }) {
  const { memoryHigh, outdated } = relayHealthFlags(health);
  const restarts = health && health.restarts > 0
    ? ` · restarted ${health.restarts}×${health.lastExitReason ? ` (last: ${health.lastExitReason})` : ""}`
    : "";
  return (
    <span className="flex flex-col gap-0.5" data-testid="relay-health">
      {!flagsOnly && health && (
        <span className="text-muted-foreground">
          v{health.version} · {health.rssMb} MB{restarts}
        </span>
      )}
      {memoryHigh && (
        <span className="text-warning" data-flag="memory-high">
          Memory high ({health!.rssMb} MB, over {RELAY_MEMORY_HIGH_MB} MB) — it restarts itself at its cap
        </span>
      )}
      {outdated && (
        <span className="text-warning" data-flag="outdated">
          Relay update available — run <code>npm i -g @podway/relay@latest</code>, then <code>relay restart</code>
        </span>
      )}
    </span>
  );
}
