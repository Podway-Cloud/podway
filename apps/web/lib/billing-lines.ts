import { accountFreePodId } from "@podway/control-plane";
import { POD_TIERS, type PodSize } from "@podway/shared/tiers";
import { priceForRamGb, tierForRamGb, SUSPENDED_USD } from "./pricing-catalog";
import type { PodLine } from "@/components/billing-view";

/** The billing page's "Pods this month" lines. The account's free pod (the same rule billing bills by,
 * control-plane accountFreePodId) is $0 and shown as Free, so it stays out of the monthly total. */
export function billingLines(
  pods: { id: string; name?: string | null; size: PodSize; status: string }[],
  meta: { ref?: string | null; offer?: string | null; createdAt?: Date | null },
): PodLine[] {
  const freePod = accountFreePodId(pods.map((p) => ({ podId: p.id, size: p.size, status: p.status })), meta);
  return pods.map((p) => {
    const suspended = p.status === "suspended";
    const ram = POD_TIERS[p.size]?.memoryGb ?? 0;
    const free = p.id === freePod;
    return {
      slug: p.id,
      name: p.name?.trim() || p.id,
      sizeLabel: suspended ? "Suspended" : (tierForRamGb(ram)?.name ?? POD_TIERS[p.size]?.label ?? p.size),
      usd: free ? 0 : suspended ? SUSPENDED_USD : (priceForRamGb(ram) ?? 0),
      free,
    };
  });
}
