/** Design C gate: cloud, signed in, no pod yet (a gone pod does not count), and not "See all apps". */
export function showFirstPod(o: { oss: boolean; signedIn: boolean; pods: { status: string }[] | null; seeAll: boolean }): boolean {
  if (o.oss || !o.signedIn || o.seeAll || !o.pods) return false;
  return o.pods.filter((p) => p.status !== "gone").length === 0;
}
