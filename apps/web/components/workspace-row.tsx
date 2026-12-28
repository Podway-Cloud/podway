import Link from "next/link";
import { ChevronRight, Code2, GitFork, Globe } from "lucide-react";
import { launchHref } from "@/lib/launch-href";

/** One workspace on Create a pod: a thin row that opens the create screen. */
export default function WorkspaceRow({ entry: e, enabled, publicRef }: {
  entry: { name: string; title: string; short: string };
  enabled: boolean;
  publicRef?: string;
}) {
  const Icon = e.name === "byo-project" ? GitFork : e.name === "public-project" ? Globe : Code2;
  const row = "flex h-full items-center gap-3 rounded-xl border border-border bg-[var(--fill-strong)]/30 px-3.5 py-3 transition-colors ";
  const body = (
    <>
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-[var(--link-accent)] text-[var(--fill-strong)]" aria-hidden>
        <Icon className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[14.5px] font-semibold leading-tight">{e.title}</span>
        <span className="mt-0.5 block text-[12.5px] leading-snug text-muted-foreground">{e.short}</span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </>
  );
  return enabled ? (
    <Link href={launchHref(e.name, publicRef)} aria-label={`Launch ${e.title}`} className={row + "hover:border-[var(--link-accent)]/60"}>
      {body}
    </Link>
  ) : (
    <div className={row + "opacity-70"}>{body}</div>
  );
}
