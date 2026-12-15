import { redirect } from "next/navigation";
import SelfhostLanding from "./selfhost-landing";
import { editionOss, getCurrentUser } from "@/lib/session";
import {
  selfhostLandingMetadata,
  selfhostLandingStructuredData,
} from "@/lib/selfhost-landing-metadata";

export const dynamic = "force-dynamic";

// The same page as / (podway.io IS the self-host landing since 2026-10-07): canonical to / so search
// engines index one URL (SEO audit, 2026-10-25). Not redirected: old campaign links still point here.
export const metadata = selfhostLandingMetadata("https://podway.io");

export default async function SelfhostPage() {
  if (editionOss()) redirect("/dashboard");
  const user = await getCurrentUser();
  const jsonLd = selfhostLandingStructuredData("https://podway.io/selfhost");
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c"),
        }}
      />
      <SelfhostLanding user={user} />
    </>
  );
}
