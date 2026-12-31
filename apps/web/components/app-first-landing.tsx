"use client";

import { useEffect, useState } from "react";
import { Activity, ArrowUpRight, Check, Copy, DatabaseBackup, Eye, EyeOff, Loader2, MessageSquareText, ShieldCheck, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AgentLogo } from "@/components/agent-logo";
import { recordAppOpened, revealPodSecret } from "@/lib/actions";
import { getPodAppListening } from "@/lib/api-fetch";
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
 * an eye button + Copy. The value comes from the Secrets tab's own owner-gated, audited action (each fetch logs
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
        <div className={`flex min-h-9 min-w-0 flex-1 items-center rounded-md border border-border pr-1 ${shown ? "" : "bg-muted/40"}`}>
          <code
            aria-label={`Sign-in ${what}`}
            className={`ph-no-capture min-w-0 flex-1 px-2.5 py-1.5 font-mono text-[13px] ${shown ? "select-all break-all text-foreground" : "select-none text-muted-foreground"}`}
          >
            {shown && value !== null ? value : "••••••••••••"}
          </code>
          <button
            type="button"
            aria-label={shown ? `Hide ${what}` : `Show ${what}`}
            aria-busy={loading}
            disabled={loading}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-white/[0.06] hover:text-foreground"
            onClick={async () => {
              if (shown) return setShown(false);
              if ((await fetchValue()) !== null) setShown(true);
            }}
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : shown ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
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
/** The env's own set-up line in plain words: "Pulling hermes… 40s" → "downloading the app… 40s". */
export const deployLine = (raw: string) => raw.replace(/^Pulling \S+?(…|\.\.\.|\s|$)/, "downloading the app…");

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
 * App-first landing: one screen, one job (owner, 2026-12-29; it replaced the 3-checkbox list of 2026-11-29, whose
 * Open button led to an error page while the app was still being set up).
 *   1. wait:  the app does not answer yet. Only what happens now; nothing to press.
 *   2. open:  it answers. The sign-in and one button.
 *   3. use:   opened once. The same button, then the optional AI admin and what Podway does for it.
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
  openedBefore = false,
  onOpened,
}: {
  /** The owner opened this app before, on any device. */
  openedBefore?: boolean;
  /** The app was opened: the page can show the rest. */
  onOpened?: () => void;
  guide?: AppGuide | null;
  /** Claude or Codex is signed in on this pod: the AI admin card turns into "connected, ask it". */
  agentSignedIn?: boolean;
  /** Watch app / Automatic app updates are on for this pod (Settings): the strip only claims what is on. */
  watched?: boolean;
  autoUpdates?: boolean;
  /** Connect Codex (a ChatGPT plan), when this pod can run it. */
  onConnectChatGpt?: () => void;
  /** The pod is in its first minutes: an app that does not answer yet is being set up, not restarting. */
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
    const t = setInterval(poll, appUp ? 10_000 : 4_000); // quicker while someone waits for the button
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [slug, appUp]);
  // The port can be open before the app answers behind it, so a running first set-up always counts as waiting.
  const waiting = !!deploying || appUp === false || (appUp === null && firstStart);
  const failed = !!deploying && /did not finish/i.test(deploying);

  // "Opened" and "sign-in used", per pod per browser: moves to screen 3 at once, and analytics counts each once.
  const [ticks, setTicks] = useState<string[]>([]);
  useEffect(() => setTicks(readTicks(slug)), [slug]);
  const tick = (id: string) =>
    setTicks((t) => {
      if (t.includes(id)) return t;
      track("first_min_step", { env, step: id });
      const next = [...t, id];
      try {
        localStorage.setItem(ticksKey(slug), JSON.stringify(next));
      } catch {
        /* private mode: kept for this visit */
      }
      return next;
    });

  const opened = openedBefore || agentSignedIn || ticks.includes("open");
  useEffect(() => {
    if (opened) onOpened?.();
  }, [opened, onOpened]);

  if (waiting)
    return (
      <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4" data-testid="app-waiting" role="status">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          {!failed && <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />}
          {failed ? `${appTitle} is not set up yet` : firstStart || deploying ? `Setting up ${appTitle}` : `${appTitle} is starting`}
        </h2>
        {failed ? (
          <p className="text-sm text-muted-foreground">{deploying}</p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              {firstStart || deploying ? "The first time can take a few minutes. " : ""}You don&apos;t need to do anything. The button to open it
              appears here when it&apos;s ready.
            </p>
            {deploying && <p className="text-[12.5px] text-muted-foreground">Now: {deployLine(deploying)}</p>}
          </>
        )}
      </div>
    );

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4" data-testid="app-live">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <span className="size-2 shrink-0 rounded-full bg-success" aria-hidden />
            {appTitle} is {opened ? "running" : "ready"}
          </h2>
          {!opened && (
            <p className="mt-1 text-sm text-muted-foreground">
              {signIn ? "Copy the password, then open the app and sign in." : "Open it and create your admin account."}
            </p>
          )}
        </div>
        {signIn && <AppSignIn slug={slug} signIn={signIn} onUsed={() => tick("signin")} />}
        {/* The post-create walkthrough's first coach mark ("Open it in a new tab") points here. */}
        <div data-tour="preview">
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
        </div>
        {opened && guide?.firstStep && (
          <p data-testid="first-action" className="text-sm text-muted-foreground">
            <span className="font-semibold text-foreground">{guide.firstStep.title}.</span> {guide.firstStep.how}
          </p>
        )}
      </div>
      {opened && guide?.jobs && (
        <AiAdminCard
          env={env}
          appTitle={appTitle}
          jobs={guide.jobs}
          signedIn={agentSignedIn}
          onConnect={onConnect}
          onConnectChatGpt={onConnectChatGpt}
        />
      )}
      {opened && <AlreadyRunning watched={watched} autoUpdates={autoUpdates} className="rounded-xl border border-border/60 p-4" />}
    </div>
  );
}
