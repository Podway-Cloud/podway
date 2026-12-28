import EnvGallery from "@/components/env-gallery";
import DashboardPage from "@/components/dashboard-page";
import FirstPodPicker from "@/components/first-pod-picker";
import { editionOss, getCurrentUser } from "@/lib/session";
import { getPodService } from "@/lib/pod-service";
import { showFirstPod } from "@/lib/first-pod";

export const dynamic = "force-dynamic";

/** The environment marketplace. The user-facing job is creating a pod; playbooks
 * and workspaces are the two ways to start one. */
export const metadata = { title: "Create a pod" };

export default async function EnvironmentsPage({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const { all } = await searchParams;
  const user = await getCurrentUser();
  const pods = user && !editionOss() ? await getPodService().listPods(user.id).catch(() => null) : null;
  if (showFirstPod({ oss: editionOss(), signedIn: !!user, pods, seeAll: all === "1" })) return <FirstPodPicker />;
  return (
    <DashboardPage
      title="Create a pod"
      intro={editionOss() ? "Start a workspace for your own project." : <>Pick a ready-made app, or <a href="#workspaces" className="text-foreground underline underline-offset-2">start a workspace</a> for your own project.</>}
      wide
    >
      <EnvGallery />
    </DashboardPage>
  );
}
