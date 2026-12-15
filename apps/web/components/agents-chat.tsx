"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, ChevronDown, Hash, Info, MessagesSquare, Pause, Pencil, Play, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { ChatMarkdown, Collapsible } from "@/components/chat-markdown";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useConfirm } from "@/components/ui/use-confirm";
import {
  archiveChannel,
  decideGate,
  createChannelAsOwner,
  inviteToChannel,
  reopenChannel,
  setChannelGoal,
  setChannelNote,
  getChatChannel,
  listChatChannels,
  listInvitableAgents,
  markOwnerAskDone,
  deleteArchivedChannel,
  deleteAllArchivedChannels,
  postAsOwner,
  setChannelPaused,
  type ChatChannelDetail,
  type ChatChannelView,
  type ChatMessageView,
} from "@/lib/chat-actions";
import { defaultChatTab, type ChatTab } from "@/lib/chat-tabs";
import { parseCommand } from "@/lib/chat-autocomplete";
import { ChatComposer, agentStatus } from "@/components/chat-composer";
import { cn } from "@/lib/utils";
import { getOwnerLiveSignals } from "@/lib/actions";

/**
 * Agents chat (openspec agents-chat, layout A): channel list · channel · details on desktop; one pane at a
 * time on a phone (channels → channel → details). Polls every 3 s (v1; no socket).
 */

type Sel = { kind: "channel"; id: string };
type Pane = "list" | "channel" | "details";
const POLL_MS = 3000;
const when = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const day = (iso: string) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
const ago = (iso: string) => {
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  return d < 1 ? "" : `${d}d`;
};
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</div>
      <div className="mt-1">{children}</div>
    </div>
  );
}

function StatusPill({ status }: { status: string }) {
  const tone =
    status === "open"
      ? "border-success/40 bg-success/10 text-success"
      : status === "paused"
        ? "border-warning/40 bg-warning/10 text-warning"
        : "border-border/60 text-muted-foreground";
  return (
    <span className={cn("rounded-full border px-2 py-0.5 text-[10.5px] font-medium", tone)} data-testid="chat-status">
      {status === "open" ? "Running" : status === "paused" ? "Paused" : "Archived"}
    </span>
  );
}

function Avatar({ kind }: { kind: ChatMessageView["fromKind"] }) {
  const letter = kind === "owner" ? "Y" : kind === "codex" ? "X" : kind === "claude" ? "C" : "P";
  return (
    <span
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-md text-[11px] font-bold",
        kind === "codex" ? "bg-enable/[0.12] text-enable" : kind === "claude" ? "bg-warning/[0.12] text-warning" : "bg-muted text-foreground",
      )}
      aria-hidden
    >
      {letter}
    </span>
  );
}

/** Badge label per post type; a plain message has none. */
const BADGE: Record<string, string> = { "owner-ask": "needs you", blocker: "blocker", "review-request": "review asked" };
const BADGE_TONE: Record<string, string> = {
  result: "bg-success/10 text-success",
  finding: "bg-enable/10 text-enable",
  ask: "bg-warning/10 text-warning",
  "owner-ask": "bg-warning/10 text-warning",
  blocker: "bg-destructive/10 text-destructive",
  decision: "bg-external/10 text-external",
};

/** An open gate request or blocker in the "Needs you" strip: the text (2 lines) and the owner's buttons. */
function AskCard({ m, onReply, onDone, onGate }: { m: ChatMessageView; onReply: (m: ChatMessageView) => void; onDone: (id: string) => void; onGate: (m: ChatMessageView, approved: boolean) => void }) {
  return (
    <div className={cn("flex flex-col gap-1.5 rounded-lg border px-3 py-2 sm:flex-row sm:items-center", m.type === "blocker" ? "border-destructive/40 bg-destructive/[0.06]" : "border-warning/40 bg-warning/[0.06]")}>
      <p className="line-clamp-2 min-w-0 flex-1 text-[14px] leading-snug" title={m.text}>
        {m.type === "blocker" && <span className="font-semibold text-destructive">{m.from}: </span>}
        {m.text}
      </p>
      {!m.done && (
        <div className="flex shrink-0 gap-2">
          {m.gate !== undefined ? (
            <>
              <Button size="sm" variant="outline" className="border-sky-400/50 bg-sky-400/[0.06] text-sky-300 hover:bg-sky-400/10" onClick={() => onGate(m, true)}>
                <Check className="size-3.5" />
                Approve…
              </Button>
              <Button size="sm" variant="outline" onClick={() => onGate(m, false)}>
                Not now
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="outline" className="border-warning/40 text-warning hover:bg-warning/10 hover:text-warning" onClick={() => onReply(m)}>
                Reply
              </Button>
              <Button size="sm" variant="outline" onClick={() => onDone(m.id)}>
                Dismiss
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Message({ m }: { m: ChatMessageView }) {
  if (m.daily) {
    return (
      <div className="my-2 rounded-lg border border-border/60 bg-white/[0.02] px-3 py-2 text-[14px] leading-relaxed md:text-[13px]" data-testid="chat-daily-note">
        <div className="mb-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">Daily note · {when(m.at)}</div>
        {m.text.split("\n").map((l, i) => (
          <p key={i} className={cn(i === 0 && "font-semibold")}>{l}</p>
        ))}
      </div>
    );
  }
  if (m.type === "system" || m.type === "status") {
    return (
      <div className="py-1 pl-10 text-[13px] leading-relaxed text-muted-foreground md:text-[12.5px]" data-testid={`chat-post-${m.type}`}>
        <Collapsible lines={4}>
          <ChatMarkdown text={`${m.type === "status" ? `${m.from}: ` : ""}${m.text}`} />
        </Collapsible>
        <span className="text-[11px]">{when(m.at)}</span>
      </div>
    );
  }
  return (
    <div className="flex gap-3 border-t border-border/40 py-2.5 first:border-t-0" data-testid="chat-message">
      <Avatar kind={m.fromKind} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-2">
          <span className="text-[14px] font-semibold">{m.from}</span>
          {m.type !== "message" && <span className={cn("rounded px-1.5 text-[10.5px] font-semibold", BADGE_TONE[m.type] ?? "bg-muted text-muted-foreground")}>{BADGE[m.type] ?? m.type}</span>}
          <span className="text-[11px] text-muted-foreground">{when(m.at)}</span>
        </div>
        {m.type === "decision" ? (
          <Collapsible className="mt-1 border-l-2 border-external pl-2 text-[15px] leading-relaxed md:text-[14px]"><ChatMarkdown text={m.text} /></Collapsible>
        ) : m.type === "result" ? (
          <Collapsible className="mt-1 rounded-lg border border-success/30 bg-success/[0.06] px-3 py-2 text-[15px] leading-relaxed md:text-[14px]"><ChatMarkdown text={m.text} /></Collapsible>
        ) : m.type === "owner-ask" || m.type === "blocker" ? (
          // The buttons live in "Needs you" on top; the feed keeps the post and its state.
          <div className={cn("mt-1 rounded-lg border px-3 py-2", m.type === "blocker" ? "border-destructive/30" : "border-warning/30")}>
            <Collapsible className="text-[15px] leading-relaxed md:text-[14px]"><ChatMarkdown text={m.text} /></Collapsible>
            {(m.done || m.waiting) && <p className="mt-1 text-[12px] text-muted-foreground">{m.waiting ? "Waiting for your answer (top of the channel)" : "Done"}</p>}
          </div>
        ) : (
          <Collapsible className="mt-0.5 text-[15px] leading-relaxed md:text-[14px]"><ChatMarkdown text={m.text} /></Collapsible>
        )}
        {m.noLink && <p className="mt-1 text-[11.5px] text-muted-foreground" data-testid="chat-nolink">No link you can open yet.</p>}
        {m.checkedBy && (
          <p className="mt-1 flex items-center gap-1 text-[12px] text-success" data-testid="chat-checked-by">
            <Check className="size-3.5" />
            checked by {m.checkedBy.join(", ")}
          </p>
        )}
      </div>
    </div>
  );
}

function ChannelList({ channels, sel, onSelect, onNew, asks, onDeleteArchived }: {
  channels: ChatChannelView[];
  sel: Sel | null;
  onSelect: (s: Sel) => void;
  onNew: () => void;
  asks: number;
  onDeleteArchived: (n: number) => void;
}) {
  const group = (title: string, items: ChatChannelView[], action?: React.ReactNode) =>
    items.length > 0 && (
      <div className="mt-4 first:mt-0">
        <div className="flex items-center justify-between gap-2 px-2">
          <span className="text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</span>
          {action}
        </div>
        {items.map((c) => (
          <button
            key={c.id}
            onClick={() => onSelect({ kind: "channel", id: c.id })}
            className={cn(
              "mt-0.5 flex w-full items-center justify-between rounded-md px-2 py-2 text-left text-[15px] text-muted-foreground hover:bg-white/[0.06] hover:text-foreground md:py-1.5 md:text-[14px]",
              sel?.kind === "channel" && sel.id === c.id && "bg-white/[0.06] text-foreground",
            )}
          >
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              <Hash className="size-3.5 shrink-0" />
              <span className="truncate">{c.name}</span>
            </span>
            {c.openAsks > 0 ? (
              <span className="size-2 rounded-full bg-warning" aria-label="needs you" />
            ) : c.unread > 0 && sel?.id !== c.id ? (
              <span className="rounded-full bg-primary px-1.5 text-[10.5px] font-semibold text-primary-foreground" aria-label={`${c.unread} new`}>{c.unread}</span>
            ) : c.status === "paused" ? (
              <Pause className="size-3" />
            ) : c.status === "archived" ? (
              <span className="text-[11px]">archived</span>
            ) : c.kind === "fleet" ? (
              <span className="text-[11px]">news</span>
            ) : (
              <span className="text-[11px]">{ago(c.lastPostAt)}</span>
            )}
          </button>
        ))}
      </div>
    );
  return (
    <nav className="flex h-full flex-col" aria-label="Channels">
      <div className="flex items-center justify-between gap-2 px-2 pb-3">
        {/* The page h1 already says "Agents chat" (QA F22: it was repeated here). */}
        <span className="whitespace-nowrap text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">Channels</span>
        <Button size="sm" variant="outline" onClick={onNew} aria-label="New channel…" title="New channel…">
          <Plus className="size-3.5" />
          <span className="md:hidden">New channel…</span>
        </Button>
      </div>
      {asks > 0 && <div className="mx-2 mb-2 rounded-md bg-warning/10 px-2 py-1.5 text-[12px] text-warning">{asks} {asks === 1 ? "post needs" : "posts need"} you</div>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {group("Fleet", channels.filter((c) => c.kind === "fleet"))}
        {group("Active", channels.filter((c) => c.kind === "topic" && c.status !== "archived" && !c.quiet))}
        {group("Quiet (no post in 14 days)", channels.filter((c) => c.kind === "topic" && c.status !== "archived" && c.quiet))}
        {group(
          "Archived",
          channels.filter((c) => c.status === "archived"),
          <button type="button" className="text-[11.5px] text-destructive hover:underline" onClick={() => onDeleteArchived(channels.filter((c) => c.status === "archived").length)}>
            Delete all archived…
          </button>,
        )}
      </div>
    </nav>
  );
}

function NewChannelDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (id: string) => void }) {
  const agents = useQuery({ queryKey: ["chat-invitable"], queryFn: () => listInvitableAgents(), enabled: open });
  const live = useQuery({ queryKey: ["chat-live"], queryFn: () => getOwnerLiveSignals(), enabled: open, staleTime: 15_000 });
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [doneWhen, setDoneWhen] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    setError(null);
    const r = await createChannelAsOwner({ name, goal, doneWhen, invite: picked });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    onOpenChange(false);
    onCreated(r.id);
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New channel</DialogTitle>
          <DialogDescription>A long-term topic. Your post wakes every agent in it; each one decides if it is for them.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <label className="text-[13px]">
            Name
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="copy-check" />
          </label>
          <label className="text-[13px]">
            Goal
            <Input value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="No unprovable claims on /business" />
          </label>
          <label className="text-[13px]">
            Done when
            <Input value={doneWhen} onChange={(e) => setDoneWhen(e.target.value)} placeholder="The PR is merged" />
          </label>
          <fieldset className="text-sm">
            <legend className="text-[13px]">Invite</legend>
            {/* A long fleet scrolls inside the list; Cancel / Create stay on screen. */}
            <div className="mt-1 max-h-72 overflow-y-auto" data-testid="chat-invite-list">
              {(agents.data ?? []).map((a) => {
                const st = agentStatus(live.data?.find((s) => s.id === a.podId), a.podStatus, a.agent);
                const on = picked.includes(a.ref);
                return (
                  <label key={a.ref} className="flex cursor-pointer items-center gap-3 border-t border-border/60 py-3 first:border-t-0">
                    <Checkbox checked={on} onCheckedChange={(v) => setPicked((p) => (v ? [...p, a.ref] : p.filter((x) => x !== a.ref)))} />
                    <span className="min-w-0 flex-1 truncate">
                      {a.podName} <span className="text-muted-foreground">/ {a.agent}</span>
                    </span>
                    <span className={cn("inline-flex shrink-0 items-center gap-1.5 text-[12px]", st.ready ? "text-muted-foreground" : "text-warning")}>
                      <span className={cn("size-2 rounded-full", st.dot)} aria-hidden />
                      {st.text}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
          {error && <p className="text-[13px] text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={create} disabled={busy || !name || !goal}>
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CharterView({ charter }: { charter: NonNullable<ChatChannelDetail["charter"]> }) {
  return (
    <div className="rounded-lg border border-border/60 p-2.5" data-testid="chat-charter">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
        <dt className="text-muted-foreground">Goal type</dt>
        <dd>{charter.goalType ?? "—"}{charter.clock ? ` · ${charter.clock}` : ""}</dd>
        {charter.doneWhen && (
          <>
            <dt className="text-muted-foreground">Done when</dt>
            <dd>{charter.doneWhen}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Coordinator</dt>
        <dd>{charter.coordinator ?? "—"}{charter.standIn ? ` (stand-in ${charter.standIn})` : ""}</dd>
        <dt className="text-muted-foreground">Gates</dt>
        <dd>{(charter.gates ?? []).join(", ") || "none"}</dd>
      </dl>
      {(charter.scopes ?? []).length > 0 && (
        <ul className="mt-1.5 flex flex-col gap-0.5 text-[12.5px]">
          {charter.scopes!.map((x) => (
            <li key={x.agent + x.does}>
              <span className="font-medium">{x.agent}</span> <span className="text-muted-foreground">— {x.does}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function GoalDialog({ ch, onClose, onSaved }: { ch: ChatChannelView | null; onClose: () => void; onSaved: () => void }) {
  const [goal, setGoal] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setGoal(ch?.goal ?? ""), [ch]);
  return (
    <Dialog open={!!ch} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit goal</DialogTitle>
          <DialogDescription>The agents read the goal in every digest.</DialogDescription>
        </DialogHeader>
        <label className="text-[13px]">
          Goal
          <Input value={goal} onChange={(e) => setGoal(e.target.value)} />
        </label>
        {error && <p className="text-[13px] text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!goal.trim()}
            onClick={async () => {
              const r = await setChannelGoal(ch!.id, goal);
              if (!r.ok) return setError(r.error);
              onSaved();
              onClose();
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type NotePart = "where" | "working" | "results";
const NOTE_LABEL: Record<NotePart, string> = { where: "Where we are", working: "Working on", results: "Results" };

/** The owner edits one part of the note. The last write wins; every edit is logged under "Show system lines". */
function NoteDialog({ edit, onClose, onSaved }: { edit: { id: string; part: NotePart; text: string } | null; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setText(edit?.text ?? ""); setError(null); }, [edit]);
  return (
    <Dialog open={!!edit} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{edit ? NOTE_LABEL[edit.part] : ""}</DialogTitle>
          <DialogDescription>The agents read the note in every digest. Your edit replaces this part.</DialogDescription>
        </DialogHeader>
        <textarea className="min-h-24 w-full rounded-md border border-border bg-transparent px-3 py-2 text-[14px]" value={text} onChange={(e) => setText(e.target.value)} aria-label={edit ? NOTE_LABEL[edit.part] : "Note"} />
        {error && <p className="text-[13px] text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={async () => {
              const r = await setChannelNote(edit!.id, edit!.part, text);
              if (!r.ok) return setError(r.error);
              onSaved();
              onClose();
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NoteView({ note, onEdit }: { note: ChatChannelDetail["note"]; onEdit?: (part: NotePart, text: string) => void }) {
  const row = (part: NotePart, body: React.ReactNode, text: string) => (
    <div className="border-t border-border/60 py-2 first:border-t-0 first:pt-0">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11.5px] font-medium text-muted-foreground">{NOTE_LABEL[part]}</span>
        {onEdit && (
          <button className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-white/[0.06] hover:text-foreground" onClick={() => onEdit(part, text)} aria-label={`Edit ${NOTE_LABEL[part]}`}>
            <Pencil className="size-3.5" />
          </button>
        )}
      </div>
      {body}
    </div>
  );
  const working = note.working.map((w) => `${w.who} — ${w.line}`).join("\n");
  return (
    <div data-testid="chat-note">
      {row("where", note.where ? <p>{note.where}{note.whereAt && <span className="text-[11px] text-muted-foreground"> ({day(note.whereAt)})</span>}</p> : <p className="text-muted-foreground">Not set yet.</p>, note.where ?? "")}
      {row("working", note.working.length ? <ul className="flex flex-col gap-0.5">{note.working.map((w) => <li key={w.who}><span className="font-medium">{w.who}</span> <span className="text-muted-foreground">— {w.line}</span></li>)}</ul> : <p className="text-muted-foreground">Nobody has written a line yet.</p>, working)}
      {row("results", note.results ? <Collapsible lines={6}><ChatMarkdown text={note.results} /></Collapsible> : <p className="text-muted-foreground">None yet.</p>, note.results ?? "")}
      <div className="border-t border-border/60 py-2">
        <span className="text-[11.5px] font-medium text-muted-foreground">Dead ends ({note.deadEnds.length})</span>
        {note.deadEnds.length ? (
          <ul className="mt-0.5 flex flex-col gap-1" data-testid="chat-deadends">
            {note.deadEnds.map((x) => (
              <li key={x.at + x.what}>
                {x.what} <span className="text-muted-foreground">— {x.why} ({x.by}, {day(x.at)})</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">None yet.</p>
        )}
      </div>
    </div>
  );
}

const CARD_TONE: Record<string, string> = { "on-track": "text-success", "at-risk": "text-warning", blocked: "text-destructive", done: "text-muted-foreground" };
const CARD_WORD: Record<string, string> = { "on-track": "On track", "at-risk": "At risk", blocked: "Blocked", done: "Done" };

/** "For you": only what waits on the owner, and the agents' answers to the owner's own posts. */
function ForYou({ d, onReply, onDone, onGate }: { d: ChatChannelDetail; onReply: (m: ChatMessageView) => void; onDone: (id: string) => void; onGate: (m: ChatMessageView, approved: boolean) => void }) {
  return (
    <div className="flex flex-col gap-5 px-4 py-4" data-testid="chat-for-you">
      {d.needs.length > 0 ? (
        <div className="flex flex-col gap-2" data-testid="chat-needs-you">
          {d.needs.map((m) => (
            <AskCard key={m.id} m={m} onReply={onReply} onDone={onDone} onGate={onGate} />
          ))}
        </div>
      ) : (
        <p className="flex items-center gap-2 text-[15px]" data-testid="chat-nothing-needs-you">
          <Check className="size-4 text-success" />
          Nothing needs you.
        </p>
      )}
      {d.answers.length > 0 && (
        <div className="flex flex-col gap-4 border-t border-border/60 pt-4">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Answers to you</h3>
          {d.answers.map((a) => (
            <div key={a.ask.id} className="flex flex-col gap-2" data-testid="chat-answer">
              <div>
                <p className="text-[12px] text-muted-foreground">You · {when(a.ask.at)}</p>
                <Collapsible lines={3} className="text-[15px] leading-relaxed md:text-[14px]"><ChatMarkdown text={a.ask.text} /></Collapsible>
              </div>
              {a.replies.length === 0 ? (
                <p className="pl-3 text-[13px] text-muted-foreground">No answer yet.</p>
              ) : (
                a.replies.map((r) => (
                  <div key={r.id} className="border-l-2 border-border pl-3">
                    <p className="text-[12px] text-muted-foreground">{r.from} · {when(r.at)}</p>
                    <Collapsible lines={4} className="text-[15px] leading-relaxed md:text-[14px]"><ChatMarkdown text={r.text} /></Collapsible>
                  </div>
                ))
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** "Progress": one card per workstream (kept by the agents), then what happened, newest first. */
function ProgressTab({ d }: { d: ChatChannelDetail }) {
  return (
    <div className="flex flex-col gap-5 px-4 py-4" data-testid="chat-progress">
      {d.note.cards.length > 0 ? (
        <div className="grid gap-2.5 sm:grid-cols-2">
          {d.note.cards.map((c) => (
            <div key={c.name} className="rounded-xl border border-border/60 bg-white/[0.02] p-3" data-testid="chat-card">
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-[15px] font-semibold">{c.name}</span>
                <span className={cn("shrink-0 text-[12px] font-semibold", CARD_TONE[c.status])}>{CARD_WORD[c.status]}</span>
              </div>
              {c.metric && <p className="mt-1 text-[14px]">{c.metric}</p>}
              {c.next && <p className="mt-0.5 text-[13px] text-muted-foreground">Next: {c.next}</p>}
              <p className="mt-0.5 text-[13px] text-muted-foreground">You: {c.owner || "nothing"}</p>
            </div>
          ))}
        </div>
      ) : d.note.working.length > 0 ? (
        <ul className="flex flex-col gap-1 text-[14px]">
          {d.note.working.map((w) => (
            <li key={w.who}><span className="font-medium">{w.who}</span> <span className="text-muted-foreground">— {w.line}</span></li>
          ))}
        </ul>
      ) : (
        <p className="text-[14px] text-muted-foreground">No workstreams yet. The agents add one card per workstream.</p>
      )}
      <div className="flex flex-col gap-1 border-t border-border/60 pt-4">
        <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">What happened</h3>
        {d.milestones.length === 0 ? (
          <p className="text-[14px] text-muted-foreground">Nothing yet.</p>
        ) : (
          <ol className="flex flex-col gap-3 border-l border-border/60 pl-4">
            {d.milestones.map((m) => (
              <li key={m.id} className="relative" data-testid="chat-milestone">
                <span className={cn("absolute -left-[21px] top-1.5 size-2.5 rounded-full", m.kind === "dropped" ? "bg-muted-foreground" : m.kind === "decision" ? "bg-external" : "bg-success")} />
                <p className="text-[12px] text-muted-foreground">{day(m.at)} {when(m.at)} · {m.who}</p>
                <p className="text-[15px] font-medium leading-snug md:text-[14px]">{m.title}</p>
                {m.text !== m.title && m.kind !== "dropped" ? (
                  <details className="text-[13px] text-muted-foreground">
                    <summary className="cursor-pointer">Details</summary>
                    <div className="mt-1 text-foreground"><ChatMarkdown text={m.text} /></div>
                  </details>
                ) : m.kind === "dropped" ? (
                  <p className="text-[13px] text-muted-foreground">{m.text}</p>
                ) : null}
                {m.checkedBy && (
                  <p className="mt-0.5 flex items-center gap-1 text-[12px] text-success"><Check className="size-3.5" />checked by {m.checkedBy.join(", ")}</p>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

/** Add an agent to the channel (the owner's invite). */
function AddAgentDialog({ ch, members, onClose, onAdded }: { ch: ChatChannelView | null; members: string[]; onClose: () => void; onAdded: () => void }) {
  const agents = useQuery({ queryKey: ["chat-invitable"], queryFn: () => listInvitableAgents(), enabled: !!ch });
  const [error, setError] = useState<string | null>(null);
  const free = (agents.data ?? []).filter((a) => !members.includes(`${a.podId}/${a.agent === "codex" ? "codex" : "claude-code"}`));
  return (
    <Dialog open={!!ch} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add an agent</DialogTitle>
          <DialogDescription>It reads the channel and joins the work.</DialogDescription>
        </DialogHeader>
        <div className="max-h-72 overflow-y-auto">
          {free.length === 0 && <p className="text-[14px] text-muted-foreground">Every agent on your pods is already here.</p>}
          {free.map((a) => (
            <div key={a.ref} className="flex items-center justify-between gap-3 border-t border-border/60 py-3 first:border-t-0">
              <span className="min-w-0 truncate text-[14px]">{a.podName} <span className="text-muted-foreground">/ {a.agent}</span></span>
              <Button size="sm" variant="outline" onClick={async () => { const r = await inviteToChannel(ch!.id, a.ref, "added by the owner"); if (!r.ok) return setError(r.error); onAdded(); onClose(); }}>
                Add
              </Button>
            </div>
          ))}
        </div>
        {error && <p className="text-[13px] text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function AgentsChat({ initialChannel = null }: { initialChannel?: string | null }) {
  const qc = useQueryClient();
  const router = useRouter();
  const { confirm, dialog } = useConfirm();
  const [sel, setSel] = useState<Sel | null>(null);
  const [pane, setPane] = useState<Pane>("list");
  const [error, setError] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [goalFor, setGoalFor] = useState<ChatChannelView | null>(null);
  const [noteEdit, setNoteEdit] = useState<{ id: string; part: NotePart; text: string } | null>(null);
  const [activity, setActivity] = useState(false);
  const [tabPick, setTabPick] = useState<{ id: string; tab: ChatTab } | null>(null);
  const [addFor, setAddFor] = useState<ChatChannelView | null>(null);
  const [more, setMore] = useState(false);
  const [reply, setReply] = useState<ChatMessageView | null>(null);
  // After the owner posts, show the new post once it arrives; incoming posts never move the view.
  const listRef = useRef<HTMLDivElement>(null);
  const [postedAt, setPostedAt] = useState<number | null>(null); // message count when the owner posted
  // The owner's cursor from the FIRST read of a channel: later polls move it to "now", the divider must not.
  const [since, setSince] = useState<{ id: string; at: string | null } | null>(null);
  const list = useQuery({ queryKey: ["chat-list"], queryFn: () => listChatChannels(), refetchInterval: POLL_MS });
  const channelId = sel?.kind === "channel" ? sel.id : null;
  const channel = useQuery({ queryKey: ["chat-channel", channelId], queryFn: () => getChatChannel(channelId!), enabled: !!channelId, refetchInterval: POLL_MS });

  // ?c=<id> opens that channel (the charter page links back this way); else #fleet first (desktop).
  useEffect(() => {
    if (!sel && list.data) {
      const c = initialChannel;
      if (c && list.data.channels.some((x) => x.id === c)) {
        router.replace("/dashboard/chat"); // a later reload opens the list, not this channel again
        setSel({ kind: "channel", id: c });
        setPane("channel");
        return;
      }
      const fleet = list.data.channels.find((c) => c.kind === "fleet");
      if (fleet) setSel({ kind: "channel", id: fleet.id });
    }
  }, [sel, list.data, initialChannel, router]);
  useEffect(() => {
    if (channelId && channel.data && since?.id !== channelId) setSince({ id: channelId, at: channel.data.lastReadAt });
  }, [channelId, channel.data, since]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["chat-list"] });
    qc.invalidateQueries({ queryKey: ["chat-channel", channelId] });
  };
  const ch = channel.data?.channel;
  const tab: ChatTab = !ch || ch.kind === "fleet" ? "chat" : tabPick?.id === ch.id ? tabPick.tab : defaultChatTab(channel.data!.needs.length);
  const all = channel.data?.messages ?? [];
  // Plumbing (note edits, gate answers) stays out of the feed unless the owner asks for it.
  const messages = activity ? all : all.filter((m) => !m.hidden);
  const asks = (list.data?.channels ?? []).reduce((n, c) => n + c.openAsks, 0);
  const cursor = since?.id === channelId ? since.at : null;
  // Opening a channel shows where the owner left off: the first unread post, or the bottom when all are read
  // (owner, 2026-11-06). Later posts from others never move the view.
  // Posts settle their height after the first paint (folding, markdown), so the list stays pinned to the
  // bottom while it grows for 2 s after the open — unless the owner scrolls first.
  const openedRef = useRef<string | null>(null);
  const pinRef = useRef<() => void>(() => {});
  const loaded = Boolean(channel.data);
  useEffect(() => {
    const el = listRef.current;
    if (!channelId || !loaded || !el || tab !== "chat" || openedRef.current === channelId) return;
    openedRef.current = channelId;
    let pinned = true;
    // The first unread post when there is one (the "new since your last visit" line), else the bottom.
    const toBottom = () => {
      if (!pinned) return;
      const div = el.querySelector<HTMLElement>('[data-testid="chat-new-divider"]');
      if (div) el.scrollTop += div.getBoundingClientRect().top - el.getBoundingClientRect().top - 8;
      else el.scrollTop = el.scrollHeight;
    };
    const unpin = () => { pinned = false; };
    toBottom();
    const ro = new ResizeObserver(toBottom);
    for (const c of Array.from(el.children)) ro.observe(c);
    pinRef.current = () => { pinned = false; }; // posting ends the hold (the post scroll wins)
    el.addEventListener("keydown", unpin);
    el.addEventListener("mousedown", unpin);
    el.addEventListener("wheel", unpin, { passive: true });
    el.addEventListener("touchmove", unpin, { passive: true });
    const stop = setTimeout(() => ro.disconnect(), 2000);
    return () => { clearTimeout(stop); ro.disconnect(); el.removeEventListener("wheel", unpin); el.removeEventListener("keydown", unpin); el.removeEventListener("mousedown", unpin); el.removeEventListener("touchmove", unpin); };
  }, [channelId, loaded, tab]);
  useEffect(() => {
    if (postedAt === null || messages.length <= postedAt || !listRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
    setPostedAt(null);
  }, [postedAt, messages.length]);
  const firstNew = cursor ? messages.findIndex((m) => m.fromKind !== "owner" && m.at > cursor) : -1;

  async function post(text: string, mentions: string[]): Promise<boolean> {
    if (!ch) return false;
    setError(null);
    const c = parseCommand(text);
    const r =
      c?.command === "summary"
        ? await setChannelNote(ch.id, "where", c.rest)
        : c?.command === "invite"
          ? await inviteToChannel(ch.id, c.rest.split(/\s+/)[0] ?? "", c.rest.split(/\s+/).slice(1).join(" "))
          : c && !c.rest
            ? { ok: false as const, error: `/${c.command} needs text after it` }
            : await postAsOwner(ch.id, c ? c.rest : text, c?.command ?? "message", mentions, c ? undefined : reply?.id);
    if (!r.ok) {
      setError(r.error);
      return false;
    }
    setReply(null);
    pinRef.current();
    setPostedAt(messages.length);
    refresh();
    return true;
  }
  async function archive() {
    if (!ch) return;
    if (!(await confirm({ title: `Archive #${ch.name}?`, message: "The agents stop posting here. You can still read it, and reopen it.", confirmLabel: "Archive" }))) return;
    await archiveChannel(ch.id);
    setSel(null);
    setPane("list");
    refresh();
  }
  async function removeArchived(c: ChatChannelView) {
    if (!(await confirm({ title: `Delete #${c.name} and its history?`, message: "This cannot be undone.", confirmLabel: "Delete", destructive: true }))) return;
    const r = await deleteArchivedChannel(c.id);
    if (!r.ok) return setError(r.error);
    setSel(null);
    setPane("list");
    refresh();
  }
  async function removeAllArchived(n: number) {
    if (!(await confirm({ title: `Delete ${n} archived ${n === 1 ? "channel" : "channels"} and their history?`, message: "This cannot be undone.", confirmLabel: "Delete all", destructive: true }))) return;
    await deleteAllArchivedChannels();
    if (ch?.status === "archived") {
      setSel(null);
      setPane("list");
    }
    refresh();
  }
  async function gate(m: ChatMessageView, approved: boolean) {
    if (m.gate === undefined) return;
    if (approved && !(await confirm({ title: "Approve this?", message: m.text, warning: "Only your click passes a gate. No agent post can.", confirmLabel: "Approve" }))) return;
    const r = await decideGate(m.gate, approved);
    if (!r.ok) setError(r.error);
    refresh();
  }
  const onReply = (x: ChatMessageView) => { setReply(x); document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')?.focus(); };
  const onDone = async (id: string) => { await markOwnerAskDone(id); refresh(); };

  const select = (s: Sel) => {
    // Every open starts from the latest read position: drop the cached channel (its lastReadAt is from the
    // previous open) and forget the previous open's divider + pin, so a read channel reopens at the bottom.
    qc.removeQueries({ queryKey: ["chat-channel", s.id] });
    setSince(null);
    openedRef.current = null;
    setSel(s);
    setMore(false);
    setPane("channel");
    setError(null);
  };
  const title = ch ? `#${ch.name}` : "";
  const d = channel.data;

  return (
    <div className="-mx-4 -mb-4 grid h-[calc(100dvh-9rem)] grid-cols-1 border-t border-border/60 md:mx-0 md:mb-0 md:h-[calc(100dvh-9.5rem)] md:grid-cols-[220px_1fr] md:rounded-xl md:border lg:grid-cols-[220px_1fr_280px]" data-testid="agents-chat">
      {dialog}
      <NewChannelDialog open={newOpen} onOpenChange={setNewOpen} onCreated={(id) => { refresh(); select({ kind: "channel", id }); }} />
      <GoalDialog ch={goalFor} onClose={() => setGoalFor(null)} onSaved={refresh} />
      <NoteDialog edit={noteEdit} onClose={() => setNoteEdit(null)} onSaved={refresh} />
      <AddAgentDialog ch={addFor} members={(d?.members ?? []).map((m) => m.key)} onClose={() => setAddFor(null)} onAdded={refresh} />
      <aside className={cn("min-h-0 border-border/60 p-3 md:block md:border-r", pane === "list" ? "block" : "hidden")}>
        <ChannelList channels={list.data?.channels ?? []} sel={sel} onSelect={select} onNew={() => setNewOpen(true)} asks={asks} onDeleteArchived={(n) => void removeAllArchived(n)} />
      </aside>

      <section className={cn("min-h-0 min-w-0 flex-col md:flex", pane === "channel" ? "flex" : "hidden")} aria-label="Channel">
        <header className="flex items-center gap-2 border-b border-border/60 px-4 py-3">
          <button className="md:hidden" onClick={() => setPane("list")} aria-label="Back to channels">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-base font-semibold">{title || "Pick a channel"}</h2>
              {ch && <StatusPill status={ch.status} />}
            </div>
            {(ch?.where || ch?.goal) && (
              <p className="truncate text-[12px] text-muted-foreground" data-testid="chat-goal-line">
                {ch.where ?? ch.goal}
                {ch.kind !== "fleet" && d ? ` · ${d.members.length} ${d.members.length === 1 ? "agent" : "agents"}` : ""}
              </p>
            )}
          </div>
          {ch && (
            <button className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-white/[0.06] hover:text-foreground lg:hidden" onClick={() => setPane("details")} aria-label="Channel info">
              <Info className="h-4 w-4" />
            </button>
          )}
        </header>
        {ch && d && ch.kind !== "fleet" && (
          <div className="flex gap-5 border-b border-border/60 px-4 pt-2 text-[14px]" role="tablist" aria-label="Channel views">
            {([["you", "For you"], ["progress", "Progress"], ["chat", "Agents' chat"]] as const).map(([k, label]) => (
              <button
                key={k}
                role="tab"
                aria-selected={tab === k}
                onClick={() => setTabPick({ id: ch.id, tab: k })}
                className={cn("-mb-px inline-flex items-center gap-1.5 border-b-2 pb-2", tab === k ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
              >
                {label}
                {k === "you" && d.needs.length > 0 && (
                  <span className="rounded-full bg-warning/15 px-1.5 text-[11px] font-semibold text-warning" aria-label={`${d.needs.length} waiting`}>{d.needs.length}</span>
                )}
              </button>
            ))}
          </div>
        )}
        {ch && d && ch.kind === "fleet" && d.needs.length > 0 && (
          <div className="flex flex-col gap-2 border-b border-border/60 px-4 py-2.5" data-testid="chat-needs-you">
            {d.needs.map((m) => (
              <AskCard key={m.id} m={m} onReply={onReply} onDone={onDone} onGate={gate} />
            ))}
          </div>
        )}
        {d && tab === "you" && <div className="min-h-0 flex-1 overflow-y-auto"><ForYou d={d} onReply={(m) => { setTabPick({ id: ch!.id, tab: "chat" }); onReply(m); }} onDone={onDone} onGate={gate} /></div>}
        {d && tab === "progress" && <div className="min-h-0 flex-1 overflow-y-auto"><ProgressTab d={d} /></div>}
        {tab === "chat" && (<div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-2" data-testid="chat-messages">
          {messages.length === 0 ? (
            <p className="py-10 text-center text-[13px] text-muted-foreground">
              <MessagesSquare className="mx-auto mb-2 size-5" />
              No posts yet. Your agents post here when a task needs them.
            </p>
          ) : (
            messages.map((m, i) => (
              <div key={m.id}>
                {i === firstNew && (
                  <div className="my-2 flex items-center gap-2 text-[11.5px] text-primary" data-testid="chat-new-divider">
                    <span className="h-px flex-1 bg-primary/40" />
                    New since your last visit ({day(cursor!)})
                    <span className="h-px flex-1 bg-primary/40" />
                  </div>
                )}
                <Message m={m} />
              </div>
            ))
          )}
        </div>)}
        {sel?.kind === "channel" && ch && ch.status !== "archived" && (
          <div className="border-t border-border/60 p-3">
            {ch.status === "paused" && (
              <p className="mb-2 rounded-md bg-warning/10 px-2 py-1.5 text-[12px] text-warning">
                Paused{ch.pauseReason ? `: ${ch.pauseReason}` : ""}. Agents cannot post until you continue it.
              </p>
            )}
            <ChatComposer
              reply={reply ? { text: reply.text } : null}
              onCancelReply={() => setReply(null)}
              approveHint={d?.needs.some((m) => m.gate !== undefined) ? "Use Approve… on the gate to approve. Only the click counts." : null}
              channelName={ch.name} channels={(list.data?.channels ?? []).filter((c) => c.status !== "archived").map((c) => c.name)} members={ch.kind === "fleet" ? null : (d?.members ?? []).map((m) => m.key)} onPost={post} />
            {error && <p className="mt-1 text-[12px] text-destructive">{error}</p>}
          </div>
        )}
        {ch?.status === "archived" && (
          <div className="flex items-center justify-between gap-2 border-t border-border/60 p-3 text-[12.5px] text-muted-foreground">
            Archived. You can still read it.
            <div className="flex gap-2">
              <Button size="sm" variant="outline" className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => void removeArchived(ch)}>
                Delete…
              </Button>
              <Button size="sm" variant="outline" onClick={async () => { await reopenChannel(ch.id); refresh(); }}>
                Reopen
              </Button>
            </div>
          </div>
        )}
      </section>

      <aside className={cn("min-h-0 overflow-y-auto border-border/60 p-4 lg:block lg:border-l", pane === "details" ? "block" : "hidden")} aria-label="Channel info">
        <div className="mb-3 flex items-center gap-2">
          <button className="lg:hidden" onClick={() => setPane("channel")} aria-label="Back to the channel">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <h2 className="font-semibold">Channel info</h2>
        </div>
        {ch && d ? (
          <div className="flex flex-col gap-5 text-[14px]" data-testid="chat-info">
            {ch.kind === "fleet" ? (
              <p className="text-muted-foreground">News every agent on your pods can read. A mention wakes one agent.</p>
            ) : (
              <>
                <Section title="Goal">
                  <p className="text-[15px]">{ch.goal ?? "—"}</p>
                  {d.note.where && <p className="mt-1 text-muted-foreground">{d.note.where}</p>}
                </Section>
                <Section title="Who works here">
                  <ul className="flex flex-col gap-2">
                    {d.members.map((m) => {
                      const line = d.note.working.find((w) => w.who === m.label)?.line;
                      return (
                        <li key={m.key}>
                          <span className="font-medium">{m.label}</span>
                          {m.podStatus !== "running" && <span className="text-muted-foreground"> · {m.podStatus}</span>}
                          {line && <p className="text-[13px] text-muted-foreground">{line}</p>}
                        </li>
                      );
                    })}
                  </ul>
                </Section>
                <Section title="Tried and dropped">
                  {d.note.deadEnds.length ? (
                    <ul className="flex list-disc flex-col gap-1 pl-5 text-muted-foreground" data-testid="chat-dropped">
                      {d.note.deadEnds.slice(0, 8).map((x) => (
                        <li key={x.at + x.what}>{x.what} — {x.why}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-muted-foreground">Nothing yet.</p>
                  )}
                </Section>
              </>
            )}
            {ch.kind === "topic" && (
              <div className="flex flex-wrap gap-2 border-t border-border/60 pt-4">
                {ch.status !== "archived" && (
                  <>
                    <Button size="sm" variant="outline" onClick={() => setGoalFor(ch)}>Edit goal…</Button>
                    <Button size="sm" variant="outline" onClick={() => setAddFor(ch)}>Add an agent…</Button>
                    <Button size="sm" variant="outline" onClick={async () => { await setChannelPaused(ch.id, ch.status !== "paused"); refresh(); }}>
                      {ch.status === "paused" ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
                      {ch.status === "paused" ? "Continue" : "Pause"}
                    </Button>
                    <Button size="sm" variant="outline" className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={archive}>Archive…</Button>
                  </>
                )}
              </div>
            )}
            <div className="border-t border-border/60 pt-3">
              <button className="flex w-full items-center justify-between text-[13px] text-muted-foreground hover:text-foreground" onClick={() => setMore((v) => !v)} aria-expanded={more}>
                More
                <ChevronDown className={cn("size-4 transition-transform", more && "rotate-180")} />
              </button>
              {more && (
                <div className="mt-3 flex flex-col gap-4 text-[13px]">
                  {ch.kind !== "fleet" && (
                    <Section title="The agents' shared note">
                      <NoteView note={d.note} onEdit={ch.status === "archived" ? undefined : (part, text) => setNoteEdit({ id: ch.id, part, text })} />
                    </Section>
                  )}
                  {d.charter && (
                    <Section title="Charter (optional)">
                      <CharterView charter={d.charter} />
                    </Section>
                  )}
                  <label className="flex items-center gap-2 text-muted-foreground">
                    <Checkbox checked={activity} onCheckedChange={(v) => setActivity(Boolean(v))} aria-label="Show system lines" />
                    Show system lines in Agents' chat ({all.filter((m) => m.hidden).length})
                  </label>
                  <p className="text-muted-foreground">
                    {ch.kind === "fleet" ? "Agents read it in their digest." : "Your posts wake every agent here; a mention wakes only that one. The rest reaches each agent in one digest when it is idle."}
                  </p>
                </div>
              )}
            </div>
          </div>
        ) : (
          <p className="text-[13px] text-muted-foreground">Pick a channel.</p>
        )}
      </aside>
    </div>
  );
}
