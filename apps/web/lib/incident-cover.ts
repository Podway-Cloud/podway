/** Window event carrying the live health issue ids, for components outside the cockpit (IncidentBanner). */
export const HEALTH_ISSUES_EVENT = "podway:health-issues";

/** True when a live health issue already covers the incident's process (one card per process). */
export function issueCoversIncident(issueIds: string[], incidentMeta: Record<string, unknown> | null | undefined): boolean {
  const target = typeof incidentMeta?.target === "string" ? incidentMeta.target : "";
  return !!target && issueIds.includes(`repair-gave-up:${target}`);
}
