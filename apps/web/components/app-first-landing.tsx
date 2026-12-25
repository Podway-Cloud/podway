"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Activity, ArrowUpRight, Check, Copy, DatabaseBackup, Eye, EyeOff, Loader2, MessageSquareText, ShieldCheck, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { AgentLogo } from "@/components/agent-logo";
import { getPodAppListening, recordAppOpened, revealPodSecret } from "@/lib/actions";
import { copyText } from "@/lib/clipboard";
import { track } from "@/lib/track";
import type { AppJob, AppJobs } from "@/lib/app-jobs";
import { AI_ADMIN_PLAN_LINE, REVEAL_FAILED } from "@/lib/pod-copy";

/** A visit this much later than the first one is a "return visit" for the one gentle reminder. */
export const RETURN_VISIT_MS = 8 * 60 * 60 * 1000;

type Seen = { first: number; nudged?: boolean };

/** Pure: on this visit, is it the first landing, the one reminder, or nothing? Updates `seen`. */
export function offerMoment(seen: Seen | null, now: number): { kind: "first" | "reminder" | "none"; next: Seen } {
  if (!seen) return { kind: "first", next: { first: now } };
  if (!seen.nudged && now - seen.first >= RETURN_VISIT_MS) return { kind: "reminder", next: { ...seen, nudged: true } };
  return { kind: "none", next: seen };
}

// ponytail: per-browser flag (localStorage) — another device may show the reminder once more. A per-pod
// DB column if that ever matters.
const key = (slug: string) => `pw-app-first:${slug}`;
function readSeen(slug: string): Seen | null {
  try {
    return JSON.parse(localStorage.getItem(key(slug)) ?? "null") as Seen | null;
  } catch {
    return null;
  }
}
function writeSeen(slug: string, s: Seen) {
  try {
    localStorage.setItem(key(slug), JSON.stringify(s));
  } catch {
    /* private mode: the reminder just won't show */
  }
}

/**
 * The app's generated first sign-in, under "Open <App>": the user to sign in as and the password with
 * Reveal + Copy. The value comes from the Secrets tab's own owner-gated, audited action (each fetch logs
 * `secret_revealed`) and lives only in memory.
 */
function AppSignIn({ slug, signIn, onUsed }: { slug: string; signIn: { key: string; user: string | null }; onUsed?: () => void }) {
  const [value, setValue] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fetchValue = async (): Promise<string | null> => {
    if (value !== null) return value;
    setError(null);
    setLoading(true); // without it people pressed Reveal up to 17 times in a minute (2026-12-25)
    const r = await revealPodSecret(slug, signIn.key)
      .catch(() => ({ error: REVEAL_FAILED }))
      .finally(() => setLoading(false));
    if ("error" in r) {
      setError(r.error);
      return null;
    }
    setValue(r.value);
    onUsed?.();
    return r.value;
  };
  const what = /TOKEN/.test(signIn.key) ? "token" : "password";
  return (
    <div data-testid="app-signin" className="flex flex-col gap-1.5 text-sm">
      <p className="text-muted-foreground">
        {signIn.user ? (
          <>
            Sign in as <span className="font-mono font-semibold text-foreground">{signIn.user}</span>
          </>
        ) : (
          `Sign in with this ${what}`
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {/* ph-no-capture: once revealed this is the plain password — session replay never records it. */}
        <code
          aria-label={`Sign-in ${what}`}
          className={`ph-no-capture min-w-0 flex-1 truncate rounded-md border border-border px-2.5 py-1.5 font-mono text-[13px] ${shown ? "select-all text-foreground" : "select-none bg-muted/40 text-muted-foreground"}`}
        >
          {shown && value !== null ? value : "••••••••••••"}
        </code>
        <Button
          variant="outline"
          size="sm"
          disabled={loading}
          aria-busy={loading}
          onClick={async () => {
            if (shown) return setShown(false);
            if ((await fetchValue()) !== null) setShown(true);
          }}
        >
          {loading ? <Loader2 className="size-3.5 animate-spin" /> : shown ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
          {shown ? "Hide" : "Reveal"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={async () => {
            const v = await fetchValue();
            if (v === null || !(await copyText(v))) return; // no lying "copied" state on failure
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      {error && <p className="text-[12.5px] text-destructive">{error}</p>}
    </div>
  );
}

export type AppGuide = { firstStep: { title: string; how: string } | null; jobs: AppJobs | null };

// ponytail: per-browser ticks (localStorage), like the reminder flag above. A per-pod DB column if a
// second device ever matters.
const ticksKey = (slug: string) => `pw-first-min:${slug}`;
function readTicks(slug: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(ticksKey(slug)) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** What Podway already does for every cloud app pod — each line only while it is on for THIS pod.
 * Sources: app watch + automatic app updates (control-plane spec), backups (scripts/incus/backup-to-storagebox.sh:
 * restic, encrypted, off-box, 7 daily + 4 weekly). */
function AlreadyRunning({ watched, autoUpdates, className = "" }: { watched: boolean; autoUpdates: boolean; className?: string }) {
  const items = [
    watched && { icon: Activity, text: "Checked every 5 minutes. If it stops, Podway restarts it and emails you." },
    { icon: DatabaseBackup, text: "Backed up every night, encrypted and off-site (7 daily + 4 weekly)." },
    autoUpdates && { icon: ShieldCheck, text: "Safe weekly updates, with a restore point first and rollback." },
  ].filter(Boolean) as { icon: typeof Activity; text: string }[];
  return (
    <div data-testid="already-running" className={className}>
      <p className="text-[12.5px] font-semibold text-muted-foreground">Already running for you</p>
      <ul className="mt-1.5 grid gap-2 text-[13px] text-muted-foreground sm:grid-cols-3">
        {items.map(({ icon: Icon, text }) => (
          <li key={text} className="flex gap-2">
            <Icon className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden /> {text}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One quoted job for the AI admin: the ask, what you hand it, and (once an agent is connected) Copy. */
function JobRow({ job, copyable }: { job: AppJob; copyable: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <li className="flex gap-3 border-t border-border/60 py-3 first:border-t-0">
      <MessageSquareText className="mt-0.5 size-4 shrink-0 text-enable" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm text-foreground">&ldquo;{job.ask}&rdquo;</p>
        <p className="mt-0.5 text-[12.5px] text-muted-foreground">You give it: {job.give[0]!.toLowerCase() + job.give.slice(1)}</p>
      </div>
      {copyable && (
        <Button
          variant="outline"
          size="sm"
          aria-label={`Copy: ${job.ask}`}
          onClick={async () => {
            if (!(await copyText(job.ask))) return;
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
          {copied ? "Copied" : "Copy"}
        </Button>
      )}
    </li>
  );
}

/**
 * The optional AI admin (owner picked variant A, 2026-12-06): three real jobs for THIS app that would take
 * the owner an evening, each with what they hand it, then Connect. Once an agent is signed in it becomes
 * "connected, ask it:" with the jobs as copyable prompts.
 */
function AiAdminCard({
  env,
  appTitle,
  jobs,
  signedIn,
  onConnect,
  onConnectChatGpt,
}: {
  env: string;
  appTitle: string;
  jobs: AppJobs;
  signedIn: boolean;
  onConnect: () => void;
  onConnectChatGpt?: () => void;
}) {
  useEffect(() => track("app_ai_card_view", { app: env, signed_in: signedIn }), [env, signedIn]);
  return (
    <div data-tour="claude-offer" data-testid="ai-admin-card" className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-white/[0.04]">
          <Sparkles className="size-5 text-enable" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="font-semibold">{signedIn ? "Your AI admin is connected" : "Your AI admin, for the jobs that take an evening"}</p>
          <p className="text-sm text-muted-foreground">
            {signedIn
              ? `Ask it in plain words, in the Claude or ChatGPT app. It works inside your ${appTitle} for you.`
              : `Connect your own Claude or ChatGPT and ask in plain words. It works inside your ${appTitle} for you.`}
          </p>
        </div>
      </div>
      <ul className="flex flex-col">
        {jobs.jobs.map((j) => (
          <JobRow key={j.ask} job={j} copyable={signedIn} />
        ))}
      </ul>
      {!signedIn && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {[
              { label: "Connect Claude…", agent: "claude-code", run: onConnect },
              ...(onConnectChatGpt ? [{ label: "Connect ChatGPT…", agent: "codex", run: onConnectChatGpt }] : []),
            ].map((b) => (
              <Button
                key={b.agent}
                variant="outline"
                size="sm"
                className="border-enable/50 bg-enable/[0.06] text-enable hover:bg-enable/10"
                onClick={() => {
                  track("app_ai_connect_click", { app: env, agent: b.agent });
                  b.run();
                }}
              >
                <AgentLogo agent={b.agent} className="size-4" />
                {b.label}
              </Button>
            ))}
          </div>
          <p className="text-[12.5px] text-muted-foreground">
            {onConnectChatGpt ? AI_ADMIN_PLAN_LINE : "Needs your own paid plan: Claude Pro or Max."} Your {appTitle} works the same without it.
            {jobs.note && <> {jobs.note}</>}
          </p>
        </>
      )}
    </div>
  );
}

/**
 * App-first landing: a cloud app pod opens on its RUNNING app as three checkable first steps (owner picked
 * first-minute variant A, 2026-11-29), then the optional AI admin's jobs for this app (variant A, 2026-12-06),
 * then what Podway already does for it as a quiet strip. The agent's sign-in is the same 2-step connect every other sign-in uses (`onConnect`).
 */
export default function AppFirstLanding({
  slug,
  appTitle,
  env,
  url,
  onConnect,
  deploying = null,
  signIn = null,
  firstStart = false,
  guide = null,
  watched = true,
  autoUpdates = true,
  onConnectChatGpt,
  agentSignedIn = false,
}: {
  guide?: AppGuide | null;
  /** Claude or Codex is signed in on this pod: the AI admin card turns into "connected, ask it". */
  agentSignedIn?: boolean;
  /** Watch app / Automatic app updates are on for this pod (Settings): the strip only claims what is on. */
  watched?: boolean;
  autoUpdates?: boolean;
  /** Connect Codex (a ChatGPT plan), when this pod can run it. */
  onConnectChatGpt?: () => void;
  /** The pod is in its first minutes: the app's first open can be slow, so say so under Open. */
  firstStart?: boolean;
  slug: string;
  appTitle: string;
  env: string;
  url: string;
  onConnect: () => void;
  /** The env's own first-boot deploy milestone while it is still setting the app up, e.g. "Pulling…". */
  deploying?: string | null;
  /** The app's generated first sign-in (env manifest `signIn`); null = the app makes its admin on first visit. */
  signIn?: { key: string; user: string | null } | null;
}) {
  useEffect(() => {
    const m = offerMoment(readSeen(slug), Date.now());
    writeSeen(slug, m.next);
    if (m.kind === "first") {
      track("app_first_landed", { env });
      track("agent_offer_shown", { env, place: "landing" });
    }
  }, [slug, env]);

  // Is the app answering yet? Same pod-side probe the preview card uses (the landing has no preview frame):
  // false = nothing listening, so the app is still starting (or restarting) — never claim "ready" then.
  const [appUp, setAppUp] = useState<boolean | null>(null);
  useEffect(() => {
    let stop = false;
    const poll = () =>
      void getPodAppListening(slug)
        .then((v) => !stop && setAppUp(v))
        .catch(() => undefined);
    poll();
    const t = setInterval(poll, 10_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [slug]);
  const starting = appUp === false;

  // First-minute ticks: set by the action itself (Open, Reveal/Copy) or by hand; kept per pod.
  const [ticks, setTicks] = useState<string[]>([]);
  useEffect(() => setTicks(readTicks(slug)), [slug]);
  const tick = (id: string, on = true) =>
    setTicks((t) => {
      const next = on ? [...new Set([...t, id])] : t.filter((x) => x !== id);
      if (on && !t.includes(id)) track("first_min_step", { env, step: id });
      try {
        localStorage.setItem(ticksKey(slug), JSON.stringify(next));
      } catch {
        /* private mode: ticks last for this visit */
      }
      return next;
    });

  const openButton = (
    <Button asChild className="w-full sm:w-fit">
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => {
          track("app_opened", { env });
          void recordAppOpened(slug).catch(() => undefined);
          tick("open");
        }}
      >
        Open {appTitle} <ArrowUpRight className="size-4" />
      </a>
    </Button>
  );
  const slowHint = firstStart && <p className="text-[12.5px] text-muted-foreground">First start can take up to a minute.</p>;
  const signInBlock = signIn ? (
    <AppSignIn slug={slug} signIn={signIn} onUsed={() => tick("signin")} />
  ) : (
    <p className="text-sm text-muted-foreground">{appTitle} asks you to create it on your first visit.</p>
  );
  const firstStep = guide?.firstStep ?? (signIn
    ? { title: "Change the admin password", how: `In ${appTitle}'s own settings, after you sign in.` }
    : { title: "Bookmark your link", how: "Only you can open it until you share it." });
  const steps: { id: string; title: string; body: ReactNode }[] = [
    { id: "open", title: `Open your ${appTitle}`, body: <div className="flex flex-col gap-1.5">{openButton}{slowHint}</div> },
    { id: "signin", title: signIn ? `Sign in as ${signIn.user ?? "admin"}` : "Create your admin account", body: signInBlock },
    { id: "first", title: firstStep.title, body: <p className="text-sm text-muted-foreground">{firstStep.how}</p> },
  ];
  const done = steps.filter((x) => ticks.includes(x.id)).length;
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4" data-testid="app-live">
        {deploying ? (
          <div>
            <h2 className="text-lg font-semibold">Setting up your {appTitle}…</h2>
            <p className="text-sm text-muted-foreground">{deploying}</p>
          </div>
        ) : (
          <div>
            {starting ? (
              <p role="status" className="flex items-center gap-1.5 text-[12.5px] font-semibold text-muted-foreground">
                <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden /> Your app is starting…
              </p>
            ) : (
              <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-success">
                <span className="size-2 rounded-full bg-success" aria-hidden /> Running
              </p>
            )}
            <h2 className="mt-1 text-lg font-semibold">Your {appTitle} is {starting ? "almost ready" : "ready"}</h2>
            <p className="text-sm text-muted-foreground">Three steps to make it yours. It&apos;s private to you until you share it.</p>
          </div>
        )}
        <ol data-testid="first-min-steps" className="flex flex-col">
          {steps.map((x, i) => {
            const on = ticks.includes(x.id);
            return (
              <li
                key={x.id}
                className="flex gap-3 border-t border-border/60 py-3.5 first:border-t-0"
                data-testid={`step-${x.id}`}
                // The post-create walkthrough's first coach mark ("Open it in a new tab") points here.
                data-tour={x.id === "open" ? "preview" : undefined}
              >
                <Checkbox
                  checked={on}
                  onCheckedChange={(v) => tick(x.id, v === true)}
                  aria-label={`${x.title}: done`}
                  className="mt-0.5"
                />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <p className={`text-sm font-semibold ${on ? "text-muted-foreground line-through" : ""}`}>
                    {i + 1}. {x.title}
                  </p>
                  {x.body}
                </div>
              </li>
            );
          })}
        </ol>
        <p role="status" className="text-[12.5px] text-muted-foreground">
          {done === steps.length ? `All set. Your ${appTitle} is yours.` : `${done} of ${steps.length} done`}
        </p>
      </div>
      {guide?.jobs && (
        <AiAdminCard
          env={env}
          appTitle={appTitle}
          jobs={guide.jobs}
          signedIn={agentSignedIn}
          onConnect={onConnect}
          onConnectChatGpt={onConnectChatGpt}
        />
      )}
      <AlreadyRunning watched={watched} autoUpdates={autoUpdates} className="rounded-xl border border-border/60 p-4" />
    </div>
  );
}
