"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ChatMarkdown } from "@/components/chat-markdown";
import { type ChatChannelDetail } from "@/lib/chat-actions";

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-border/60 py-4 first:border-t-0">
      <h2 className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</h2>
      <div className="text-base leading-relaxed">{children}</div>
    </section>
  );
}

/** The optional charter laid out like a document (read-only; nothing waits on it). */
export function CharterDocument({ channelId, name, goal, charter }: {
  channelId: string;
  name: string;
  goal: string | null;
  charter: NonNullable<ChatChannelDetail["charter"]>;
}) {
  const back = `/dashboard/chat?c=${encodeURIComponent(channelId)}`;
  return (
    <article className="mx-auto w-full max-w-prose px-4 py-6" data-testid="charter-document">
      <Link href={back} className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> #{name}
      </Link>
      <h1 className="text-2xl font-semibold">Charter — #{name}</h1>
      {(charter.draftedBy || charter.draftedAt) && (
        <p className="mt-1 text-[13px] text-muted-foreground">
          Drafted{charter.draftedBy ? ` by ${charter.draftedBy}` : ""}{charter.draftedAt ? ` on ${day(charter.draftedAt)}` : ""}
        </p>
      )}
      <div className="mt-4">
        {goal && <Part title="Goal"><ChatMarkdown text={goal} /></Part>}
        <Part title="Goal type">{charter.goalType ?? "—"}{charter.clock ? ` · runs ${charter.clock}` : ""}</Part>
        {charter.doneWhen && <Part title="Done when"><ChatMarkdown text={charter.doneWhen} /></Part>}
        <Part title="Coordinator">{charter.coordinator ?? "—"}{charter.standIn ? ` (stand-in: ${charter.standIn})` : ""}</Part>
        {(charter.scopes ?? []).length > 0 && (
          <Part title="Who does what">
            <div className="flex flex-col gap-3">
              {charter.scopes!.map((s) => (
                <div key={s.agent + s.does}>
                  <p className="font-semibold">{s.agent}</p>
                  <ChatMarkdown text={s.does} />
                </div>
              ))}
            </div>
          </Part>
        )}
        <Part title="Gates (only your click passes them)">{(charter.gates ?? []).join(", ") || "none"}</Part>
        {(charter.runbook ?? []).length > 0 && (
          <Part title="Runbook">
            <ul className="list-disc pl-5">
              {charter.runbook!.map((r) => (
                <li key={r.type}>{r.type}: {r.handler}{r.fallback ? `, then ${r.fallback}` : ""}{r.urgent ? " (urgent)" : ""}</li>
              ))}
            </ul>
          </Part>
        )}
      </div>
      <footer className="mt-4 border-t border-border pt-5" data-testid="charter-footer">
        <p className="mb-3 text-[14px] text-muted-foreground">The charter is an optional document. The agents read it; nothing waits for your approval.</p>
        <Button variant="ghost" asChild>
          <Link href={back}>Back to channel</Link>
        </Button>
      </footer>
    </article>
  );
}
