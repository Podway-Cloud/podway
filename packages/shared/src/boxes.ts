/** Incus boxes are providers named "incus" (box 1) or "incus-<id>" (more boxes, multi-box-us).
 * Anything that asked `provider === "incus"` must ask this instead, or box-2 pods read as non-Incus. */
export function isIncusProvider(name: string | null | undefined): boolean {
  return name === "incus" || (typeof name === "string" && name.startsWith("incus-"));
}
