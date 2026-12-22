/** Ask the pod to start this agent's login; its link or device code, or null when a login already runs. Safe to
 * repeat. Never throws. */
export async function connectAgent(
  slug: string,
  agent: string,
  codexLogin: "browser" | "device" = "browser",
): Promise<{ authUrl: string | null; error?: string }> {
  try {
    const res = await fetch(`/api/pods/${encodeURIComponent(slug)}/connect`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent, codexLogin }),
    });
    const b = (await res.json().catch(() => null)) as { authUrl?: string | null; error?: string } | null;
    return res.ok ? { authUrl: b?.authUrl ?? null } : { authUrl: null, error: b?.error ?? `request failed (${res.status})` };
  } catch {
    return { authUrl: null, error: "no connection" };
  }
}
