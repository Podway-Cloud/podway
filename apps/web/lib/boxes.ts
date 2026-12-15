import { isAdmin } from "./access-rules";

/** One Incus box as the web shows it (multi-box-us): provider name, region label, gate ceiling. Pure. */
export interface BoxInfo {
  name: string;
  region: string;
  ramGb?: number;
}

/** The box a pod row names: its box's region, else the raw provider (a non-Incus pod). */
export function boxLabel(provider: string | null | undefined, boxes: BoxInfo[]): string {
  return boxes.find((b) => b.name === provider)?.region ?? provider ?? "—";
}

/** The box a launch may be pinned to: only an admin (allowlisted + verified email, as requireAdmin) and only a
 * configured box. Anyone else's pick is dropped and placement decides — never trust the client. */
export function launchBoxFor(
  user: { email: string; emailVerified: boolean },
  box: string | undefined,
  boxes: BoxInfo[],
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (!box || !user.emailVerified || !isAdmin(user.email, env)) return undefined;
  return boxes.some((b) => b.name === box) ? box : undefined;
}
