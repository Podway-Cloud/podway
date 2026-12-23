// Dev-only harness (404 in production): the REAL create wizard as a no-card account on the free path sees it. e2e
// runs with billing off, so the spec answers the launch action itself with the refusal the server would send.
import { notFound } from "next/navigation";
import LaunchConfigure from "@/components/launch-configure";
import { getEnvironmentDetail } from "@/lib/environments";
import { requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function Harness({ searchParams }: { searchParams: Promise<{ env?: string }> }) {
  if (process.env.NODE_ENV === "production") notFound();
  await requireUser();
  const detail = await getEnvironmentDetail((await searchParams).env === "umami" ? "umami" : "uptime-kuma");
  if (!detail) notFound();
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8">
      <LaunchConfigure
        env={detail.name}
        secrets={detail.secrets}
        byoRepo={detail.byoRepo}
        publicRepo={detail.publicRepo}
        minSize={detail.minSize}
        agentIds={detail.agentIds}
        enabled
        ram={{ used: 0, cap: 2, unlimited: false }}
        oss={false}
        billingEnabled
        hasCard={false}
        creditCents={0}
        freeRamGb={2}
      />
    </main>
  );
}
