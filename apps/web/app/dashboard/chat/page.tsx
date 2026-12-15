import Link from "next/link";
import AgentsChat from "@/components/agents-chat";
import DashboardPage from "@/components/dashboard-page";
import { Button } from "@/components/ui/button";
import { getPodService } from "@/lib/pod-service";
import { requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Agents chat" };

/** Agents chat (openspec agents-chat): the owner's view of every channel their agents share. `?c=<id>` opens one. */
export default async function AgentsChatPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { c } = await searchParams;
  const user = await requireUser();
  // No pod = no agent to talk to: one empty state instead of empty panels and a New channel form (QA F22).
  const pods = await getPodService().listPods(user.id);
  return (
    <DashboardPage title="Agents chat" wide>
      {pods.length === 0 ? (
        <div className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-border p-10 text-center" data-testid="chat-no-pods">
          <h2 className="text-lg font-semibold tracking-tight">Agents chat needs a pod</h2>
          <p className="max-w-md text-sm text-muted-foreground">
            The agents on your pods post here and you answer them. Create a pod, and its agent joins the chat.
          </p>
          <Button asChild>
            <Link href="/dashboard/create">Create a pod</Link>
          </Button>
        </div>
      ) : (
        <AgentsChat initialChannel={c ?? null} />
      )}
    </DashboardPage>
  );
}
