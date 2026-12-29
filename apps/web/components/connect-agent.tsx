"use client";

import { useEffect, useRef, useState } from "react";
import { track } from "@/lib/track";
import { pasteFail, pasteFailMessage, type PasteFail } from "@/lib/paste-outcome";

import { SESSION_INTERRUPT_WARNING } from "@/lib/pod-copy";
import { ArrowUpRight, Check, ClipboardPaste, ExternalLink, FileX, Info, Loader2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PasteCodeInput } from "@/components/paste-code-input";
import { CopyCodeButton } from "@/components/copy-code-button";
import { TeamHelpDialog } from "@/components/team-help-dialog";

/**
 * Connect your Claude (or Codex) account — ONE component for the set-up page and every reconnect /
 * sign-in-again path. Claude (owner-approved redesign, 2026-11-10: the 3-step screen had too much text):
 * two steps in place — (1) "Sign in with Claude ↗"; once that was tapped, (2) "Paste code", which reads
 * the clipboard and submits at once, with a typed fallback. It renders its own title. Codex: (1) copy the
 * device code; (2) open OpenAI and enter it; (3) the page continues by itself.
 *
 * Presentational only: the caller owns the sign-in state and the rejected-code logic.
 */
export function ConnectAgent(
  props:
    | {
        agent: "claude";
        /** The sign-in link; null while the pod is still getting it. */
        authUrl: string | null;
        /** Seconds spent waiting for the link (shown while it's null, when known). */
        waitingSeconds?: number;
        linkOpened: boolean;
        onOpenLink: () => void;
        code: string;
        onCode: (v: string) => void;
        /** Submit the code; "Paste code" passes the pasted code (state may not have caught up yet). */
        onSubmit: (code?: string) => void;
        submitting: boolean;
        submitted: boolean;
        /** Why the last code failed, if it did (the caller's rejected-code logic): "timeout", "expired", or any
         * other reason = the code was rejected. Shown with one next step, "Get a new link". */
        rejected?: string | false | null;
        /** "Get a new link" after a failed paste. Defaults to `onNewLink`. */
        onRetryLink?: () => void;
        /** The code never reached the pod; the reason from the send. */
        sendError?: string | null;
        /** Ask the pod for a fresh link (the reconnect wizard); shown under the link in step 1. */
        onNewLink?: () => void;
        /** "Sign in through your pod", for networks that block claude.ai (the caller gates it on
         * `?remote_signin=1`). When set it IS the sign-in: one "Open sign-in" button replaces the
         * link and paste-code steps. */
        onRemoteSignin?: () => void;
        /** "setup" (default): part of the 5-step set-up, so "Step x of 2". "reconnect": a fresh sign-in on a
         * pod that had one, titled "Sign in to Claude again", no step count. */
        context?: "setup" | "reconnect";
        /** Step 1's title when the context's default doesn't fit. */
        title?: string;
      }
    | {
        agent: "codex";
        deviceCode: string | null;
        waitingSeconds?: number;
        /** Minutes until the device code expires (the reconnect wizard knows it). */
        expiresInMin?: number | null;
        /** Ask the pod for a fresh code; shown under the code in step 1. */
        onNewLink?: () => void;
        /** Switch to the "Paste the link" browser sign-in (phones lead with the code). */
        onUseLink?: () => void;
        /** Set by the sign-in wizard (no page header of its own): render the ONE title + plan line + warning. */
        context?: "setup" | "reconnect";
        /** The "Paste the link" browser sign-in (owner, 2026-11-10): the SAME two steps as Claude. When set,
         * it replaces the device code; `onUseCode` switches back to the device code. */
        browser?: Omit<ClaudeProps, "agent" | "onRemoteSignin" | "title"> & { onUseCode?: () => void };
      },
) {
  // Sign-in funnel (owner, 2026-10-23: of 2 recent creators, 1 stalled here and left, and nothing
  // showed where). One event per step; `waited_s` shows a slow "Getting the sign-in link…".
  const agent = props.agent;
  const link = props.agent === "codex" ? props.deviceCode : props.authUrl;
  // Only the set-up page of a new workspace pod passes no context; app pods and later sign-ins use the wizard.
  const context = props.context ?? (props.agent === "codex" ? props.browser?.context : undefined);
  const shown = useRef(false);
  useEffect(() => {
    if (link && !shown.current) {
      shown.current = true;
      track("agent_signin_link_shown", { agent, waited_s: props.waitingSeconds ?? null, place: context ? "wizard" : "setup_page", reconnect: context === "reconnect" });
    }
  }, [link, agent, props.waitingSeconds, context]);
  const rejected = props.agent === "claude" ? props.rejected : null;
  useEffect(() => {
    if (rejected) track("agent_code_rejected", { agent, reason: rejected });
  }, [rejected, agent]);

  if (props.agent === "codex" && props.browser) return <TwoStepConnect brand="codex" {...props.browser} agent="claude" />;
  if (props.agent === "codex") {
    const { deviceCode, waitingSeconds, expiresInMin, onNewLink, onUseLink } = props;
    const head = props.context && <ConnectHeader brand="codex" reconnect={props.context === "reconnect"} />;
    if (!deviceCode)
      return head ? (
        <div className="flex flex-col gap-4">
          {head}
          <Waiting what="sign-in code" seconds={waitingSeconds} />
        </div>
      ) : (
        <Waiting what="sign-in code" seconds={waitingSeconds} />
      );
    return (
      <div className="flex flex-col gap-4">
        {head}
        {onUseLink && <CodexMethodSwitch value="device" onChange={(v) => v === "browser" && onUseLink()} />}
        <ol className="flex flex-col">
          <Step n={1} title="Turn on Device code login in ChatGPT (once)">
            <Button asChild variant="outline" className="w-fit">
              <a
                href={CHATGPT_SECURITY}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => track("agent_signin_link_opened", { agent: "codex", settings: true })}
              >
                <ExternalLink className="size-3.5" /> Open ChatGPT security settings
              </a>
            </Button>
            <p className="text-[12.5px] text-muted-foreground" data-hint="device-code-login">
              Settings → Security → <strong className="font-medium text-foreground">Device code login</strong>. On a work
              (Team/Business) account, your admin turns it on.{" "}
              <a href={DEVICE_LOGIN_HELP} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                How
              </a>
            </p>
          </Step>
          <Step n={2} title="Copy this code">
            <CopyCodeButton code={deviceCode} className="self-start px-3 py-2 text-lg tracking-[0.15em]" />
            {expiresInMin != null && (
              <span className="text-[12.5px] text-muted-foreground">
                {expiresInMin > 0 ? `Expires in ${expiresInMin} min` : "Expired"}
              </span>
            )}
            {onNewLink && <NewLink what="Code" onClick={onNewLink} />}
          </Step>
          <Step n={3} title="Open OpenAI and enter it" last>
            <Button asChild variant="outline" className="w-fit">
              <a
                href="https://auth.openai.com/codex/device"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => track("agent_signin_link_opened", { agent: "codex" })}
              >
                <ExternalLink className="size-3.5" /> Open OpenAI sign-in
              </a>
            </Button>
            <p className="text-[13px] text-muted-foreground">Sign in with your ChatGPT account. This page continues by itself.</p>
          </Step>
        </ol>
        <StillWaiting deviceCode={deviceCode} onNewLink={onNewLink} />
      </div>
    );
  }

  return <TwoStepConnect brand="claude" {...props} />;
}

type ClaudeProps = Extract<Parameters<typeof ConnectAgent>[0], { agent: "claude" }>;

/** Why "Paste code" could not fill the box. */
export type ClipboardResult = { ok: true; code: string } | { ok: false; reason: "missing" | "denied" | "empty" };

/** Read the sign-in code from the clipboard. Called inside the click handler (browsers allow it only there). */
export async function readClipboardCode(
  clip: Pick<Clipboard, "readText"> | undefined = typeof navigator === "undefined" ? undefined : navigator.clipboard,
): Promise<ClipboardResult> {
  if (!clip?.readText) return { ok: false, reason: "missing" };
  try {
    const code = (await clip.readText()).trim();
    return code ? { ok: true, code } : { ok: false, reason: "empty" };
  } catch {
    return { ok: false, reason: "denied" };
  }
}

/** A Claude sign-in code is about 90 characters. Senkat pasted 3 (2026-11-10): Claude rejected it and the pod
 * sat at "sign-in didn't finish". Catch an obvious non-code here, before it costs a round trip. */
export function notAClaudeCode(text: string): boolean {
  return text.trim().length < 10;
}

const PLAN_URL = "https://claude.com/pricing";

/** The words that differ between the Claude code and the Codex "Paste the link" sign-in. */
const BRAND = {
  claude: {
    name: "Claude",
    title: "Connect Claude",
    again: "Sign in to Claude again",
    button: "Sign in with Claude",
    steps: ["Sign in and tap Authorize", "Copy the code Claude shows", "Come back to this tab and paste it"],
    pasteTitle: "Paste the code from Claude",
    pasteHint: "Claude shows the code after you tap Authorize. Copy it, then paste it here.",
    paste: "Paste code",
    placeholder: undefined as string | undefined,
    reopen: "No code yet? Open Claude again",
    sent: "Code sent. Connecting Claude…",
  },
  codex: {
    name: "Codex",
    title: "Connect ChatGPT",
    again: "Sign in to ChatGPT again",
    button: "Sign in with ChatGPT",
    steps: ["Sign in with ChatGPT", "You’ll see an error page like this", "Copy its address (tap the address bar → Copy) and come back here"],
    pasteTitle: "Paste the link",
    pasteHint: "Copied the address of the page that didn’t load? Tap Paste.",
    paste: "Paste link",
    placeholder: "http://127.0.0.1:1455/auth/callback?…" as string | undefined,
    reopen: "Open ChatGPT sign-in again",
    sent: "Link sent. Connecting Codex…",
  },
} as const;

/** Owner copy for a Codex link the pod refused (pod-agent /agent/input → CodexCallbackError). */
export function codexLinkError(error: string | null | undefined): string | null {
  if (!error) return null;
  if (/expired/.test(error)) return "That link is old — sign in again.";
  if (/state_mismatch|invalid/.test(error)) return "That isn’t the link from the page that didn’t load. Copy its address and paste it again.";
  return null;
}

/** The ONE header of a Connect screen: title, plan line, and the interrupt warning only on reconnect. The
 * sign-in wizard also shows it while a sign-in starts, so the page never repeats or loses it. */
export function ConnectHeader({ brand, reconnect, step }: { brand: "claude" | "codex"; reconnect: boolean; step?: 1 | 2 }) {
  const b = BRAND[brand];
  return (
    <div className="flex flex-col gap-1">
      {step && !reconnect && <p className="text-[11.5px] font-semibold uppercase tracking-wider text-primary">Step {step} of 2</p>}
      <h2 className="text-lg font-semibold">{reconnect ? b.again : b.title}</h2>
      <p className="text-[13px] text-muted-foreground">
        {brand === "codex" ? (
          "Codex uses your ChatGPT Plus, Pro or Business plan."
        ) : (
          <>
            Uses your Claude{" "}
            <a href={PLAN_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
              Pro or Max
            </a>{" "}
            plan.
          </>
        )}
      </p>
      {reconnect && <p className="text-[12px] text-muted-foreground">{SESSION_INTERRUPT_WARNING}</p>}
    </div>
  );
}

function TwoStepConnect(props: ClaudeProps & { brand: "claude" | "codex"; onUseCode?: () => void }) {
  const { waitingSeconds, linkOpened, onOpenLink, code, onCode, submitting, submitted, onNewLink, onRemoteSignin } = props;
  const b = BRAND[props.brand];
  const isCodex = props.brand === "codex";
  const trackAgent = isCodex ? "codex" : "claude";
  const reconnect = props.context === "reconnect";
  const fail = pasteFail(props.rejected);
  const authUrl = fail === "expired" ? null : props.authUrl; // never offer a link that no longer works
  const retry = props.onRetryLink ?? onNewLink;
  const step2 = linkOpened && !onRemoteSignin;
  const [notCode, setNotCode] = useState(false);
  const submit = () => {
    if (!isCodex && notAClaudeCode(code)) return setNotCode(true);
    setNotCode(false);
    track("agent_code_submitted", { agent: trackAgent });
    props.onSubmit();
  };
  // After mount only: the server can't know, and a mismatch would break hydration.
  const [canPaste, setCanPaste] = useState(false);
  useEffect(() => setCanPaste(typeof navigator !== "undefined" && typeof navigator.clipboard?.readText === "function"), []);
  const [clipError, setClipError] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const inputBox = useRef<HTMLDivElement>(null);
  const wasStep2 = useRef(step2);
  useEffect(() => {
    if (step2 && !wasStep2.current) titleRef.current?.focus();
    wasStep2.current = step2;
  }, [step2]);
  const paste = async () => {
    const r = await readClipboardCode();
    track("agent_signin_paste_clicked", { ok: r.ok, reason: r.ok ? null : r.reason });
    if (!r.ok) {
      setClipError(true);
      inputBox.current?.querySelector("input")?.focus();
      return;
    }
    setClipError(false);
    onCode(r.code);
    if (!isCodex && notAClaudeCode(r.code)) return setNotCode(true);
    setNotCode(false);
    track("agent_code_submitted", { agent: "claude" });
    props.onSubmit(r.code);
  };
  const openLink = () => {
    track("agent_signin_link_opened", { agent: trackAgent });
    onOpenLink();
  };
  const eyebrow = (n: 1 | 2) =>
    reconnect ? null : (
      <p className="text-[11.5px] font-semibold uppercase tracking-wider text-primary">Step {n} of 2</p>
    );
  const plan = (
    <a href={PLAN_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
      Pro or Max
    </a>
  );

  if (!step2)
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          {eyebrow(1)}
          <h2 className="text-lg font-semibold">{props.title ?? (reconnect ? b.again : b.title)}</h2>
          <p className="text-[13px] text-muted-foreground">
            {isCodex ? (
              "Codex uses your ChatGPT Plus, Pro or Business plan."
            ) : reconnect ? (
              <>Uses your Claude {plan} plan.</>
            ) : (
              <>Ask in plain words, and Claude does the work on your pod. You need a Claude {plan} plan.</>
            )}
          </p>
          {reconnect && !props.title && <p className="text-[12.5px] text-muted-foreground">{SESSION_INTERRUPT_WARNING}</p>}
        </div>
        {isCodex && props.onUseCode && (
          <CodexMethodSwitch value="browser" onChange={(v) => v === "device" && props.onUseCode?.()} />
        )}
        {/* Step 1 already holds a link (a new one after a rejected code): "Get a new link" only when that expired. */}
        {fail && <PasteFailure fail={fail} agent={trackAgent} onRetry={fail === "expired" ? retry : undefined} />}
        {onRemoteSignin ? (
          <>
            <p className="text-[13px] text-muted-foreground">
              Sign in to Claude in a browser that runs on your pod. It comes back here by itself.
            </p>
            <Button
              className="w-full sm:w-fit"
              onClick={() => {
                track("agent_remote_signin_opened", { agent: "claude" });
                onRemoteSignin();
              }}
            >
              Open sign-in
            </Button>
          </>
        ) : authUrl && isCodex ? (
          <>
            <CodexHeadsUp authUrl={authUrl} onOpen={openLink} />
            {onNewLink && <NewLink what="Link" onClick={onNewLink} />}
          </>
        ) : authUrl ? (
          <>
            <Button asChild size="lg" className="w-full sm:w-fit">
              <a href={authUrl} target="_blank" rel="noopener noreferrer" onClick={openLink}>
                {b.button} <ArrowUpRight className="size-4" />
              </a>
            </Button>
            <ol className="flex flex-col gap-1.5 text-[13px] text-muted-foreground">
              {b.steps.map((t, i) => (
                <li key={t} className="flex items-center gap-2">
                  <span aria-hidden className="flex size-5 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">
                    {i + 1}
                  </span>
                  {t}
                </li>
              ))}
            </ol>
            {onNewLink && <NewLink what="Link" onClick={onNewLink} />}
          </>
        ) : fail === "expired" ? null : (
          <Waiting what="sign-in link" seconds={waitingSeconds} />
        )}
        {isCodex ? null : (
          <p className="text-[12.5px] text-muted-foreground">
            Other ways to connect: <TeamHelpDialog />
          </p>
        )}
      </div>
    );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        {eyebrow(2)}
        <h2 ref={titleRef} tabIndex={-1} className="text-lg font-semibold outline-none">
          {b.pasteTitle}
        </h2>
        <p className="text-[13px] text-muted-foreground">{b.pasteHint}</p>
      </div>
      {submitted || submitting ? (
        <p className="inline-flex items-center gap-2 rounded-lg border border-success/40 bg-success/10 px-3 py-2.5 text-sm font-medium text-success">
          {submitted ? <Check className="size-4" /> : <Loader2 className="size-4 animate-spin" />}
          {/* Changing text sits alone in its element: in a translated page React cannot update it beside a sibling. */}
          <span>{submitted ? b.sent : "Connecting…"}</span>
        </p>
      ) : (
        <>
          {canPaste && (
            <Button size="lg" className="w-full sm:w-fit" onClick={() => void paste()}>
              <ClipboardPaste className="size-4" /> {b.paste}
            </Button>
          )}
          <div aria-live="polite" className="contents">
            {clipError && (
              <p role="alert" data-reason="clipboard" className="text-sm text-destructive">
                Couldn&rsquo;t read the clipboard. Type or long-press to paste the code below.
              </p>
            )}
            {props.sendError && (
              <p role="alert" data-reason={isCodex && codexLinkError(props.sendError) ? "link" : "send"} className="text-sm text-destructive">
                {(isCodex && codexLinkError(props.sendError)) || <>Couldn&rsquo;t send the code to your pod: {props.sendError}. Paste it again.</>}
              </p>
            )}
            {notCode && (
              <p role="alert" data-reason="not-a-code" className="text-sm text-destructive">
                That isn&rsquo;t the code. Copy the whole code Claude shows, then paste it here.
              </p>
            )}
            {fail && <PasteFailure fail={fail} agent={trackAgent} onRetry={retry} />}
          </div>
          {canPaste && (
            <div className="flex items-center gap-3 text-[12px] text-muted-foreground">
              <span className="h-px flex-1 bg-border" />
              or type it
              <span className="h-px flex-1 bg-border" />
            </div>
          )}
          <div ref={inputBox}>
            <PasteCodeInput
              value={code}
              onChange={onCode}
              onSubmit={() => code.trim() && submit()}
              submitLabel="Connect"
              hideSubmit={!code.trim()}
              hidePasteIcon
              placeholder={b.placeholder}
            />
          </div>
          {isCodex && (
            <details className="text-[13px] text-muted-foreground">
              <summary className="cursor-pointer text-[var(--link-accent)]">How do I copy it?</summary>
              <ul className="mt-1.5 flex flex-col gap-1">
                <li>iPhone: tap the address bar, tap it again, then Copy.</li>
                <li>Android: tap the address bar, then the copy icon.</li>
                <li>Computer: click the address bar, then Ctrl+C (⌘C on a Mac).</li>
              </ul>
            </details>
          )}
        </>
      )}
      {authUrl && (
        <p className="text-[13px]">
          <a
            href={authUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => track("agent_signin_link_opened", { agent: trackAgent, again: true })}
            className="inline-flex items-center gap-1 text-[var(--link-accent)] underline-offset-2 hover:underline"
          >
            {b.reopen} <ArrowUpRight className="size-3.5" />
          </a>
        </p>
      )}
      {onNewLink && <NewLink what="Link" onClick={onNewLink} />}
    </div>
  );
}

function Step({
  n,
  title,
  done = false,
  last = false,
  children,
}: {
  n: number;
  title: string;
  done?: boolean;
  last?: boolean;
  children: React.ReactNode;
}) {
  return (
    <li className={`flex gap-3 py-3 first:pt-0 ${last ? "pb-0" : "border-b border-border/60"}`}>
      <span
        aria-hidden
        className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border text-[12px] font-semibold ${
          done ? "border-success/50 bg-success/15 text-success" : "border-primary/60 text-primary"
        }`}
      >
        {done ? <Check className="size-3.5" /> : n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="text-sm font-medium">{title}</span>
        {children}
      </div>
    </li>
  );
}

// OpenAI's Codex auth page: "Enable device code login in your ChatGPT security settings (personal
// account) or ChatGPT workspace permissions (workspace admin)". With it off, `codex login --device-auth`
// just polls until it times out, with no error on our side (openai/codex#34817).
const DEVICE_LOGIN_HELP = "https://developers.openai.com/codex/auth";
// ChatGPT's own settings deep link (Settings → Security). A client-side route, so a fetch can't prove it
// opens the Security tab; the copy names the path too, so the owner can click there if it lands on chat.
const CHATGPT_SECURITY = "https://chatgpt.com/#settings/Security";

/** Codex "Paste the link", step 1 (owner-approved, 2026-11-24): users missed the 3 small lines and stalled
 * on the error page. The warning, a picture of that page and the button live in ONE card, so ChatGPT can't
 * be opened without seeing what comes next. */
function CodexHeadsUp({ authUrl, onOpen }: { authUrl: string; onOpen: () => void }) {
  const [s1, s2, s3] = BRAND.codex.steps;
  const num = (n: number) => (
    <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-warning/15 text-[11px] font-semibold text-warning">
      {n}
    </span>
  );
  return (
    <section data-testid="codex-heads-up" aria-labelledby="codex-heads-up-title" className="flex flex-col gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4">
      <h3 id="codex-heads-up-title" className="flex items-start gap-2 text-[15px] font-semibold text-warning">
        <TriangleAlert className="mt-0.5 size-4 shrink-0" />
        The next page will show an error — that&rsquo;s normal.
      </h3>
      <ol className="flex flex-col gap-2 text-[13.5px] text-foreground">
        <li className="flex items-center gap-2">{num(1)}{s1}</li>
        <li className="flex flex-col gap-2">
          <span className="flex items-center gap-2">{num(2)}{s2}</span>
          <ErrorPagePicture />
        </li>
        <li className="flex items-start gap-2">{num(3)}<span>{s3}</span></li>
      </ol>
      <Button asChild size="lg" className="w-full sm:w-fit">
        <a href={authUrl} target="_blank" rel="noopener noreferrer" onClick={onOpen}>
          {BRAND.codex.button} <ArrowUpRight className="size-4" />
        </a>
      </Button>
    </section>
  );
}

/** A small, brand-free drawing of the error page ChatGPT lands on (127.0.0.1:1455 on the owner's device). */
function ErrorPagePicture() {
  return (
    <div
      role="img"
      aria-label="Example of the error page: the address bar, highlighted, reads 127.0.0.1:1455/auth/callback?code=… and the page says This site can’t be reached. Copy that address."
      className="overflow-hidden rounded-lg border border-border bg-background shadow-sm sm:ml-7 sm:max-w-sm"
    >
      <div aria-hidden className="flex items-center gap-1.5 border-b border-border/60 bg-white/[0.04] px-2.5 py-2">
        <span className="size-2 rounded-full bg-muted-foreground/40" />
        <span className="size-2 rounded-full bg-muted-foreground/40" />
        <span className="size-2 rounded-full bg-muted-foreground/40" />
        <span className="ml-1.5 flex min-w-0 flex-1 items-center gap-1.5 rounded-md bg-card px-2 py-1 font-mono text-[11px] text-foreground ring-2 ring-warning">
          <Info className="size-3 shrink-0 text-muted-foreground" />
          <span className="truncate">127.0.0.1:1455/auth/callback?code=…</span>
        </span>
      </div>
      <div aria-hidden className="flex flex-col gap-1 px-4 py-4">
        <FileX className="size-6 text-muted-foreground" />
        <span className="text-[13px] font-semibold text-foreground">This site can&rsquo;t be reached</span>
        <span className="text-[11.5px] text-muted-foreground">127.0.0.1 refused to connect.</span>
      </div>
    </div>
  );
}
export const STILL_WAITING_AFTER_MS = 3 * 60_000;

// When each device code first showed. Keyed by code so a new code restarts the wait and a remount
// doesn't. ponytail: module-level map, never pruned; a few short strings per page load.
const codeShownAt = new Map<string, number>();

/** After 3 min on one code with no sign-in: a calm nudge about the setting most people miss. */
function StillWaiting({ deviceCode, onNewLink }: { deviceCode: string; onNewLink?: () => void }) {
  if (!codeShownAt.has(deviceCode)) codeShownAt.set(deviceCode, Date.now());
  const due = codeShownAt.get(deviceCode)! + STILL_WAITING_AFTER_MS;
  const [, rerender] = useState(0);
  useEffect(() => {
    const left = due - Date.now();
    if (left <= 0) return;
    const t = setTimeout(() => rerender((n) => n + 1), left);
    return () => clearTimeout(t);
  }, [due]);
  const late = Date.now() >= due;
  useEffect(() => {
    if (late) track("agent_signin_hint_shown", { agent: "codex", hint: "still_waiting" });
  }, [late]);
  if (!late) return null;
  return (
    <p className="text-[12.5px] text-muted-foreground" data-hint="still-waiting">
      Still waiting? Check that Device code login is on, then get a new code.
      {onNewLink && (
        <>
          {" "}
          <button type="button" onClick={onNewLink} className="font-medium text-foreground underline underline-offset-2 hover:text-[var(--link-accent)]">
            Get a new code
          </button>
        </>
      )}
    </p>
  );
}

/** The result of a failed paste, with its one next step. */
function PasteFailure({ fail, agent, onRetry }: { fail: PasteFail; agent: "claude" | "codex"; onRetry?: () => void }) {
  return (
    <div
      role="alert"
      data-testid="paste-result"
      data-outcome={fail}
      className="flex flex-col gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5"
    >
      <p className="flex items-start gap-2 text-sm text-destructive">
        <TriangleAlert className="mt-0.5 size-4 shrink-0" />
        <span>{pasteFailMessage(fail, agent)}</span>
      </p>
      {onRetry && (
        <Button size="sm" variant="outline" className="w-fit" onClick={onRetry}>
          Get a new link
        </Button>
      )}
    </div>
  );
}

function NewLink({ what, onClick }: { what: "Link" | "Code"; onClick: () => void }) {
  return (
    <p className="text-[12.5px] text-muted-foreground">
      {what} expired or not working?{" "}
      <button type="button" onClick={onClick} className="font-medium text-foreground underline underline-offset-2 hover:text-[var(--link-accent)]">
        Get a new one
      </button>
    </p>
  );
}

function Waiting({ what, seconds }: { what: string; seconds?: number }) {
  return (
    <p className="flex items-start gap-2 text-sm">
      <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" />
      <span>
        Getting your {what}…{seconds != null && <span className="text-muted-foreground">{` ${seconds}s`}</span>}
        {seconds != null && (
          <>
            <br />
            <span className="text-[12.5px] text-muted-foreground">
              {seconds < 20 ? "Starting it in the pod…" : "Still working — this can take up to a minute on first boot."}
            </span>
          </>
        )}
      </span>
    </p>
  );
}

/** The Connect screen's title and hint, one wording for the set-up page and the sign-in / reconnect wizard. */
export function connectCopy(agent: "claude" | "codex", reconnect = false): { title: string; hint: string } {
  const account = agent === "codex" ? "ChatGPT" : "Claude";
  if (reconnect)
    return {
      title: `Reconnect your ${account} account`,
      hint: `About 30 seconds. This signs ${agent === "codex" ? "Codex" : "Claude"} out and starts a fresh sign-in. ${SESSION_INTERRUPT_WARNING}`,
    };
  return {
    title: `Connect your ${account} account`,
    hint:
      agent === "codex"
        ? "About 30 seconds. Your pod runs Codex on your own ChatGPT plan — you do this once."
        : "About 30 seconds. Your pod runs on your own Claude Pro or Max plan. Sign in with the account you already pay for. You do this once.",
  };
}

const CODEX_METHODS = [
  { id: "browser", label: "With a link", hint: "No ChatGPT setting needed · an error page opens, you copy its address" },
  { id: "device", label: "With a code", hint: "No error page · turn on Device code login in ChatGPT once" },
] as const;

/** How to sign in to ChatGPT: the link (computer default) or the device code (phone default). A radiogroup
 * like the repo's other segmented choices (theme switcher, launch-configure), plus arrow keys and a roving
 * tab stop. Picking the other option starts that login, as the old "Use a code / link instead" links did. */
export function CodexMethodSwitch({
  value,
  onChange,
  disabled = false,
}: {
  value: "browser" | "device";
  onChange: (v: "browser" | "device") => void;
  disabled?: boolean;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const pick = (i: number) => {
    const m = CODEX_METHODS[i];
    refs.current[i]?.focus();
    if (m.id !== value) onChange(m.id);
  };
  return (
    <div role="radiogroup" aria-label="How to sign in to ChatGPT" className="grid grid-cols-2 gap-1 rounded-lg border border-border p-1">
      {CODEX_METHODS.map((m, i) => {
        const on = m.id === value;
        return (
          <button
            key={m.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            disabled={disabled}
            onClick={() => pick(i)}
            onKeyDown={(e) => {
              if (["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key)) {
                e.preventDefault();
                pick(1 - i); // two options: any arrow goes to the other
              }
            }}
            className={`flex flex-col items-start gap-0.5 rounded-md px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 ${
              on ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-white/[0.06] hover:text-foreground"
            }`}
          >
            <span className="text-sm font-medium">{m.label}</span>
            <span className="text-[11.5px] leading-snug text-muted-foreground">{m.hint}</span>
          </button>
        );
      })}
    </div>
  );
}
