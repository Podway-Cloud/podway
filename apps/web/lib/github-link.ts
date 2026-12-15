/** "owner/name" from a GitHub link or "owner/name" text; null when it isn't one. Accepts
 * https://github.com/owner/name(.git)(/…), github.com/owner/name, and owner/name. */
export function parseGithubRepo(input: string): string | null {
  const s = input.trim().replace(/^https?:\/\//i, "").replace(/^(www\.)?github\.com\//i, "");
  const m = s.match(/^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?(?:[/?#].*)?$/);
  if (!m || m[2] === "." || m[2] === "..") return null;
  return `${m[1]}/${m[2]}`;
}
