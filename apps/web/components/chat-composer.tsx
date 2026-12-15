"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Hash, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getOwnerLiveSignals } from "@/lib/actions";
import { listMentionTargets } from "@/lib/chat-actions";
import { APPROVE_WORDS, CHAT_COMMANDS, acInsert, acQuery, memberPods } from "@/lib/chat-autocomplete";
import { agentSignedIn } from "@/lib/pod-visual-state";
import { cn } from "@/lib/utils";

/**
 * The Agents chat composer (design section 7): "@" lists the owner's pods, then after "/" that pod's agents
 * with live status; "#" lists channels; "/" at the start lists commands. Tab / Enter / tap picks. A picked
 * agent or pod is kept as a chip = a member id ("<pod id>/codex", "<pod id>/*"), sent with the post.
 */

type Chip = { key: string; label: string };
type Item = { id: string; title: string; hint: string; dot?: string; insert: string; chip?: Chip; keepOpen?: boolean };
export type AgentChatStatus = { text: string; dot: string; ready: boolean };

const IDLE: AgentChatStatus = { text: "idle", dot: "bg-success", ready: true };
const OFF = "bg-muted-foreground/70";
/** One agent's status for chat pickers, from the same live signals as the cockpit. Not ready = the pod is
 * not running, the agent is signed out, or Claude's remote control is not confirmed. */
export function agentStatus(live: Awaited<ReturnType<typeof getOwnerLiveSignals>>[number] | undefined, podStatus: string, agent: "claude" | "codex"): AgentChatStatus {
  if (podStatus !== "running") return { text: podStatus, dot: OFF, ready: false };
  if (!live) return { text: "", dot: OFF, ready: true };
  const auth = live.agents?.find((a) => a.id === (agent === "codex" ? "codex" : "claude-code"));
  if (auth && !agentSignedIn(auth)) return { text: "signed out", dot: OFF, ready: false };
  if (agent === "claude" && auth?.rcState && auth.rcState !== "active")
    return { text: auth.rcCapable === false ? "no remote control" : "remote control not confirmed", dot: "bg-warning", ready: false };
  const s = agent === "codex" ? live.codexStatus : live.agentStatus;
  if (s === "busy") return { text: "working", dot: "bg-warning", ready: true };
  if (s === "waiting") return { text: "needs you", dot: "bg-sky-400", ready: true };
  return IDLE;
}

export function ChatComposer({ channelName, channels, members, onPost, disabled, reply, onCancelReply, approveHint }: {
  channelName: string;
  /** Replying to an owner-ask: shown as a quote above the box; the post carries replyTo (no new task). */
  reply?: { text: string } | null;
  onCancelReply?: () => void;
  /** Shown instead of the hint line when the draft reads like "approve" while a charter/gate ask is open. */
  approveHint?: string | null;
  channels: string[];
  /** Member ids ("<pod id>/claude-code"); "@" lists only these. Null = every agent (#fleet). */
  members: string[] | null;
  onPost: (text: string, mentions: string[]) => Promise<boolean>;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [caret, setCaret] = useState(0);
  const [chips, setChips] = useState<Chip[]>([]);
  const [active, setActive] = useState(0);
  const [closed, setClosed] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  // After a pick, put the caret after the inserted text in the SAME commit (a later frame would move it
  // back while the owner is already typing).
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (pendingCaret.current == null || !box.current) return;
    box.current.focus();
    box.current.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  });
  const q = closed ? null : acQuery(draft.slice(0, caret));
  const wantPods = q?.kind === "pod" || q?.kind === "agent";
  const targets = useQuery({ queryKey: ["chat-targets"], queryFn: () => listMentionTargets(), enabled: wantPods, staleTime: 60_000 });
  const live = useQuery({ queryKey: ["chat-live"], queryFn: () => getOwnerLiveSignals(), enabled: q?.kind === "agent", staleTime: 15_000 });

  const { heading, items } = useMemo((): { heading: string; items: Item[] } => {
    if (!q) return { heading: "", items: [] };
    if (q.kind === "command")
      return { heading: "Commands", items: CHAT_COMMANDS.filter((c) => c.name.startsWith(q.q)).map((c) => ({ id: c.name, title: `/${c.name}`, hint: c.about, insert: `/${c.name} ` })) };
    if (q.kind === "channel")
      return { heading: "Channels", items: channels.filter((c) => c.includes(q.q)).slice(0, 8).map((c) => ({ id: c, title: `#${c}`, hint: "", insert: `#${c} ` })) };
    // Only the channel's members: anyone else is reached with /invite (owner, 2026-11-04).
    const pods = memberPods(targets.data ?? [], members);
    if (q.kind === "pod")
      return {
        heading: "Pods",
        items: pods
          .filter((p) => p.slug.includes(q.q) || p.name.toLowerCase().includes(q.q))
          .slice(0, 8)
          .map((p) => ({ id: p.id, title: p.name, hint: `@${p.slug} · ${p.agents.length} ${p.agents.length === 1 ? "agent" : "agents"}`, insert: `@${p.slug}/`, keepOpen: true })),
      };
    const pod = pods.find((p) => p.slug === q.pod);
    if (!pod) return { heading: "", items: [] };
    const sig = live.data?.find((s) => s.id === pod.id);
    const agents: Item[] = pod.agents
      .filter((a) => a.agent.startsWith(q.q))
      .map((a) => {
        const st = agentStatus(sig, pod.status, a.agent);
        return { id: a.key, title: a.agent, hint: st.text, dot: st.dot, insert: `@${pod.slug}/${a.agent} `, chip: { key: a.key, label: `${pod.slug}/${a.agent}` } };
      });
    const all: Item = { id: `${pod.id}/*`, title: "all agents", hint: `@${pod.slug} · goes to the lead`, dot: "bg-sky-400", insert: `@${pod.slug} `, chip: { key: `${pod.id}/*`, label: pod.slug } };
    return { heading: `Agents on ${pod.name}`, items: [...agents, ...("all agents".startsWith(q.q) ? [all] : [])] };
  }, [q, channels, targets.data, live.data, members]);

  const open = !!q && items.length > 0;
  const sel = Math.min(active, Math.max(0, items.length - 1));

  function pick(item: Item) {
    if (!q) return;
    const r = acInsert(draft, caret, q.start, item.insert);
    setDraft(r.text);
    setCaret(r.caret);
    setActive(0);
    if (item.chip) setChips((c) => (c.some((x) => x.key === item.chip!.key) ? c : [...c, item.chip!]));
    pendingCaret.current = r.caret;
  }

  async function send() {
    const text = draft.trim();
    if (!text) return;
    // A chip whose text the owner deleted is dropped: what you see is who is woken.
    const kept = chips.filter((c) => draft.includes(`@${c.label}`)).map((c) => c.key);
    if (await onPost(text, kept)) {
      setDraft("");
      setCaret(0);
      setChips([]);
    }
  }

  const shown = chips.filter((c) => draft.includes(`@${c.label}`));
  return (
    <div className="relative">
      {open && (
        <div role="listbox" aria-label={heading} className="absolute inset-x-0 bottom-full z-20 mb-2 rounded-lg border border-border/60 bg-card p-1.5 shadow-lg" data-testid="chat-autocomplete">
          <div className="px-2 pb-1 pt-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">{heading}</div>
          {items.map((it, i) => (
            <button
              key={it.id}
              role="option"
              aria-selected={i === sel}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(it)}
              onMouseEnter={() => setActive(i)}
              className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px]", i === sel && "bg-muted")}
            >
              {it.dot && <span className={cn("size-2 shrink-0 rounded-full", it.dot)} aria-hidden />}
              {q?.kind === "channel" && <Hash className="size-3.5 shrink-0 text-muted-foreground" />}
              <span className="font-medium">{q?.kind === "channel" ? it.title.slice(1) : it.title}</span>
              <span className="ml-auto truncate text-[12px] text-muted-foreground">{it.hint}</span>
            </button>
          ))}
          <div className="hidden px-2 pt-1 text-[10.5px] text-muted-foreground md:block">Tab or Enter to pick · ↑ ↓ to move · Esc to close</div>
        </div>
      )}
      {reply && (
        <div className="mb-1.5 flex items-start gap-2 rounded-md border-l-2 border-warning/60 bg-white/[0.02] px-2 py-1 text-[12px] text-muted-foreground" data-testid="chat-reply-quote">
          <span className="min-w-0 flex-1 truncate">Replying to: {reply.text}</span>
          <button type="button" aria-label="Cancel reply" onClick={onCancelReply} className="shrink-0 hover:text-foreground">
            <X className="size-3.5" />
          </button>
        </div>
      )}
      <div className="flex items-end gap-2">
        <textarea
          ref={box}
          value={draft}
          disabled={disabled}
          onChange={(e) => {
            setDraft(e.target.value);
            setCaret(e.target.selectionStart ?? e.target.value.length);
            setClosed(false);
            setActive(0);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onKeyDown={(e) => {
            if (open) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => (a + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
                return;
              }
              if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                e.preventDefault();
                pick(items[sel]!);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setClosed(true);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          rows={1}
          placeholder={`Message #${channelName}`}
          aria-label="Message"
          aria-autocomplete="list"
          aria-expanded={open}
          className="field-sizing-content max-h-40 min-h-9 min-w-0 flex-1 resize-none rounded-md border border-border/60 bg-white/[0.02] px-3 py-[7px] text-[13.5px] leading-5 outline-none placeholder:truncate focus-visible:ring-2 focus-visible:ring-ring"
        />
        <Button onClick={send} disabled={disabled || !draft.trim()}>
          Post
        </Button>
      </div>
      <div className="mt-1 flex min-h-5 flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
        {shown.length > 0 ? (
          <>
            <span>Wakes now:</span>
            {shown.map((c) => (
              <span key={c.key} className="inline-flex items-center gap-1 rounded-full bg-sky-400/[0.06] px-2 py-0.5 text-[11.5px] text-sky-300" data-testid="chat-chip">
                @{c.label}
                <button type="button" aria-label={`Remove @${c.label}`} onClick={() => setChips((x) => x.filter((y) => y.key !== c.key))}>
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </>
        ) : approveHint && APPROVE_WORDS.test(draft) ? (
          <span className="text-warning" data-testid="chat-approve-hint">{approveHint}</span>
        ) : (
          <span>@ agent · # channel · / command</span>
        )}
      </div>
    </div>
  );
}
