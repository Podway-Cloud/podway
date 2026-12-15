// Dev-only harness (404 in production) for "add a card → the pod is created by itself" (owner, 2026-12-13).
// e2e runs with billing off (no Stripe), so this page mounts the REAL create wizard as a no-card account past
// the card cutoff would see it. The card on file is a cookie that the e2e-only fake "Add card" sets
// (components/add-card-dialog.tsx, NEXT_PUBLIC_PODWAY_E2E_FAKE_CARD); the create itself is the real launchPod.
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import LaunchConfigure from "@/components/launch-configure";
import { getEnvironmentDetail } from "@/lib/environments";
import { isProvisioningEnabled } from "@/lib/pod-service";
import { requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function Harness() {
  if (process.env.NODE_ENV === "production") notFound();
  await requireUser();
  const detail = await getEnvironmentDetail("byo-project");
  if (!detail) notFound();
  const hasCard = (await cookies()).get("pw-harness-card")?.value === "1";
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8">
      <LaunchConfigure
        env={detail.name}
        secrets={detail.secrets}
        byoRepo={detail.byoRepo}
        publicRepo={detail.publicRepo}
        minSize={detail.minSize}
        agentIds={detail.agentIds}
        enabled={isProvisioningEnabled()}
        ram={{ used: 0, cap: hasCard ? 64 : 0, unlimited: false }}
        oss={false}
        billingEnabled
        hasCard={hasCard}
        creditCents={0}
        freeRamGb={2}
        cardRequired={!hasCard}
      />
    </main>
  );
}
