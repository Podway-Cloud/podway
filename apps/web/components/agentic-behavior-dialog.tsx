"use client";

import { useState, type ReactNode } from "react";
import { ChevronLeft, Plus, X } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DayChips } from "@/components/ui/day-chips";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  MAX_STEPS,
  QUESTION_DELAYS,
  STEP_CHOICES,
  WAKE_PRESETS,
  describeExample,
  formatDuration,
  summarizeSchedule,
  type QuestionsMode,
  type QuestionsSetting,
  type WakeSchedule,
} from "@podway/shared/wake-schedule";

export interface AgenticBehavior {
  /** Don't let the agent stop while work is open. FREE: it refuses a stop, it never starts a turn. */
  hold: boolean;
  /** Nudge the pod when it's idle with work waiting. Each nudge is a BILLED agent turn. */
  wake: boolean;
  /** Derived from `questions.mode === "pick"` on save; still stored so an old pod-agent keeps picking. */
  autopick: boolean;
  /** When "next?" may be sent (pod-agent autopilot.ts follows the same @podway/shared rule). */
  schedule: WakeSchedule;
  /** What happens to a question the owner leaves unanswered. */
  questions: QuestionsSetting;
}

function questionsLabel(q: QuestionsSetting): string {
  if (q.mode === "wait") return "wait for me";
  if (q.mode === "asks") return `asks list after ${formatDuration(q.asksAfterMin)}`;
  return `pick recommended after ${formatDuration(q.pickAfterMin)}`;
}

/**
 * The row description, so the CURRENT STATE is readable without opening anything.
 *
 * This is the point of putting state in the row rather than inside the dialog. The mechanism's
 * failure mode is silence: a disarmed hook behaves exactly like an armed one with nothing to block,
 * and on 2026-09-06 it sat switched off for an hour while being reported as working. A switch that
 * reads "on" proves nothing; a description that states what the pod is actually doing does.
 */
export function describeAgenticBehavior(b: AgenticBehavior): ReactNode {
  // Both states, always, as labelled pairs — never a single summary word. "on" is bold so the
  // switched-on features stand out (owner, 2026-10-12).
  const state = (on: boolean) => (on ? <strong className="font-semibold text-foreground">on</strong> : "off");
  return (
    <>
      <span className="block">How much the agent works on its own when you are not there.</span>
      Relentless: {state(b.hold)} · Wake to work: {state(b.wake)} · Unanswered questions: {questionsLabel(b.questions)}
    </>
  );
}

/** Matches SettingRow's `desc` exactly — one settings design across the cockpit. */
const HINT = "mt-0.5 text-[12.5px] text-muted-foreground";
const LABEL = "text-sm font-medium";
const ROW = "border-t border-border/60 py-3.5 first:border-t-0";

/**
 * Accessible switch, matching the one in claude-settings-dialog rather than introducing a second
 * shape for the same control (see `.claude/rules/ui-patterns.md` — reuse before hand-rolling).
 */
function Toggle({
  id,
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  id: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <label htmlFor={id} className="min-w-0 cursor-pointer">
        <div className={LABEL}>{label}</div>
        {hint && <div className={HINT}>{hint}</div>}
      </label>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative mt-0.5 inline-flex h-5 w-9 flex-none items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50",
          checked ? "bg-primary" : "bg-input",
        )}
      >
        <span
          className={cn(
            "inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform",
            checked ? "translate-x-4" : "translate-x-0.5",
          )}
        />
      </button>
    </div>
  );
}

/** A minutes picker (radix Select needs string values). Keeps an off-list stored value selectable. */
function MinutesSelect({
  value,
  onChange,
  choices,
  label,
  disabled,
}: {
  value: number;
  onChange: (v: number) => void;
  choices: number[];
  label: string;
  disabled?: boolean;
}) {
  const opts = choices.includes(value) ? choices : [...choices, value].sort((a, b) => a - b);
  return (
    <Select value={String(value)} onValueChange={(v) => onChange(Number(v))} disabled={disabled}>
      <SelectTrigger size="sm" className="w-[118px]" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-h-72">
        {opts.map((m) => (
          <SelectItem key={m} value={String(m)}>
            {formatDuration(m)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const sameSchedule = (a: Omit<WakeSchedule, "tz">, b: Omit<WakeSchedule, "tz">) =>
  JSON.stringify([a.steps, a.afterLast, a.days, a.quiet]) === JSON.stringify([b.steps, b.afterLast, b.days, b.quiet]);

/** Second screen: steps, days, quiet hours, a live worked example. Edits a copy; Done keeps it, Back drops it. */
function ScheduleEditor({ value, onChange }: { value: WakeSchedule; onChange: (s: WakeSchedule) => void }) {
  const s = value;
  const set = (p: Partial<WakeSchedule>) => onChange({ ...s, ...p });
  const example = describeExample(s);
  return (
    <div className="space-y-5">
      <section aria-label="Quick picks">
        <div className="grid gap-2 sm:grid-cols-3">
          {WAKE_PRESETS.map((p) => {
            const active = sameSchedule(p.schedule, s);
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={active}
                onClick={() => set(p.schedule)}
                className={cn(
                  "flex h-full flex-col items-start justify-start rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active ? "border-primary/60 bg-primary/10" : "border-border hover:bg-white/[0.06]",
                )}
              >
                <div className="text-sm font-medium">{p.label}</div>
                <div className="mt-0.5 text-[12px] leading-snug text-muted-foreground">{p.blurb}</div>
              </button>
            );
          })}
        </div>
      </section>

      <section aria-label="Steps">
        <div className={LABEL}>Steps</div>
        <div className={HINT}>Each step waits before the next “next?”. Your next message starts again from step 1.</div>
        <ol className="mt-2">
          {s.steps.map((m, i) => (
            <li key={i} className="flex items-center gap-3 border-t border-border/60 py-2 first:border-t-0">
              <span className="inline-flex h-6 w-6 flex-none items-center justify-center rounded-full bg-muted text-[12px] font-semibold">
                {i + 1}
              </span>
              <span className="flex-1 text-sm text-muted-foreground">{i === 0 ? "Idle for" : "Then wait"}</span>
              <MinutesSelect
                value={m}
                choices={STEP_CHOICES}
                label={`Step ${i + 1}`}
                onChange={(v) => set({ steps: s.steps.map((x, j) => (j === i ? v : x)) })}
              />
              <button
                type="button"
                aria-label={`Remove step ${i + 1}`}
                disabled={s.steps.length === 1}
                onClick={() => set({ steps: s.steps.filter((_, j) => j !== i) })}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-white/[0.06] hover:text-foreground disabled:opacity-30"
              >
                <X className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ol>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={s.steps.length >= MAX_STEPS}
            onClick={() => set({ steps: [...s.steps, Math.min(1440, s.steps[s.steps.length - 1]! * 2)] })}
          >
            <Plus /> Add step
          </Button>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            After last
            <Select value={s.afterLast} onValueChange={(v) => set({ afterLast: v as WakeSchedule["afterLast"] })}>
              <SelectTrigger size="sm" className="w-[176px]" aria-label="After the last step">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="repeat">Repeat it</SelectItem>
                <SelectItem value="stop">Stop until I write</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </section>

      <section aria-label="Days" className="flex flex-wrap items-center justify-between gap-2">
        <div className={LABEL}>Days</div>
        <DayChips value={s.days} onChange={(days) => set({ days })} aria-label="Days the pod may wake" />
      </section>

      <section aria-label="Quiet hours" className="space-y-2">
        <Toggle
          id="agentic-quiet"
          checked={s.quiet !== null}
          onChange={(on) => set({ quiet: on ? { from: "22:00", to: "08:00" } : null })}
          label="Quiet hours"
          hint="No “next?” in this time. One that falls due waits until it ends."
        />
        {s.quiet && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Input
              type="time"
              aria-label="Quiet from"
              className="h-8 w-[140px]"
              value={s.quiet.from}
              onChange={(e) => e.target.value && set({ quiet: { ...s.quiet!, from: e.target.value } })}
            />
            to
            <Input
              type="time"
              aria-label="Quiet until"
              className="h-8 w-[140px]"
              value={s.quiet.to}
              onChange={(e) => e.target.value && set({ quiet: { ...s.quiet!, to: e.target.value } })}
            />
          </div>
        )}
        <p className={HINT}>Times are in your time zone: {s.tz.replace(/_/g, " ")}.</p>
      </section>

      <section aria-label="Example" className="rounded-lg bg-muted px-3.5 py-3" data-testid="wake-example">
        <div className="text-[13px] font-medium">{example.title}</div>
        <p className="mt-0.5 text-[12.5px] text-muted-foreground">{example.body}</p>
        <p className="mt-1.5 text-[12px] text-muted-foreground">
          It pauses after two wakes that changed nothing, until you write.
        </p>
      </section>
    </div>
  );
}

const MODES: { mode: QuestionsMode; label: string }[] = [
  { mode: "wait", label: "Wait for me" },
  { mode: "asks", label: "Move to my asks list" },
  { mode: "pick", label: "Pick the recommended option" },
];

/** ONE setting for a question nobody answers (replaces the asks-list half of Wake to work + "Always choose recommended"). */
function QuestionsPicker({ value, onChange, disabled }: { value: QuestionsSetting; onChange: (q: QuestionsSetting) => void; disabled?: boolean }) {
  const set = (p: Partial<QuestionsSetting>) => onChange({ ...value, ...p });
  const asksAfter = (
    <MinutesSelect
      value={value.asksAfterMin}
      choices={QUESTION_DELAYS}
      label="Move to asks list after"
      disabled={disabled}
      onChange={(asksAfterMin) => set({ asksAfterMin })}
    />
  );
  return (
    <div role="radiogroup" aria-label="Unanswered questions" className="mt-2 space-y-1.5">
      {MODES.map(({ mode, label }) => {
        const on = value.mode === mode;
        return (
          <div
            key={mode}
            className={cn("rounded-lg border px-3 py-2", on ? "border-primary/60 bg-primary/[0.06]" : "border-border")}
          >
            <button
              type="button"
              role="radio"
              aria-checked={on}
              disabled={disabled}
              onClick={() => set({ mode })}
              className="flex w-full items-center gap-2.5 text-left text-sm font-medium focus-visible:outline-none"
            >
              <span
                aria-hidden
                className={cn(
                  "inline-flex h-4 w-4 flex-none items-center justify-center rounded-full border",
                  on ? "border-primary" : "border-muted-foreground/60",
                )}
              >
                {on && <span className="h-2 w-2 rounded-full bg-primary" />}
              </span>
              {label}
            </button>
            {on && mode === "asks" && (
              <div className="mt-2 flex flex-wrap items-center gap-2 pl-6 text-[12.5px] text-muted-foreground">
                After {asksAfter} the pod adds it to your asks list and keeps working.
              </div>
            )}
            {on && mode === "pick" && (
              <div className="mt-2 space-y-2 pl-6 text-[12.5px] text-muted-foreground">
                <div className="flex flex-wrap items-center gap-2">
                  After
                  <MinutesSelect
                    value={value.pickAfterMin}
                    choices={QUESTION_DELAYS}
                    label="Pick recommended after"
                    disabled={disabled}
                    onChange={(pickAfterMin) => set({ pickAfterMin })}
                  />
                  the pod picks the option Claude marked “(Recommended)”.
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  If there is none, it moves to your asks list after {asksAfter}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

const browserTz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

/**
 * "Agentic behavior" — one settings row, a dialog with a second screen for the wake schedule.
 *
 * Relentless and Wake to work stay SEPARATE switches because the halves cost differently: holding a
 * stop is free, waking an idle pod spends a billed agent turn. Unanswered questions are ONE setting
 * (owner, 2026-12-03): wait / asks list / pick recommended-else-asks.
 */
export function AgenticBehaviorDialog({
  value,
  onSave,
  disabled,
}: {
  value: AgenticBehavior;
  onSave: (next: AgenticBehavior) => Promise<void> | void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<AgenticBehavior>(value);
  const [view, setView] = useState<"main" | "schedule">("main");
  const [schedDraft, setSchedDraft] = useState<WakeSchedule>(value.schedule);
  const [saving, setSaving] = useState(false);

  function onOpenChange(next: boolean) {
    // Re-seed from the live value on every open: a dialog that reopens showing an abandoned draft
    // tells the owner their pod is configured a way it is not. Times are the owner's CURRENT zone.
    if (next) {
      setDraft({ ...value, schedule: { ...value.schedule, tz: browserTz() } });
      setView("main");
    }
    setOpen(next);
  }

  async function save() {
    setSaving(true);
    try {
      await onSave({ ...draft, autopick: draft.questions.mode === "pick" });
      setOpen(false);
    } finally {
      setSaving(false);
    }
  }

  const [when, steps] = summarizeSchedule(draft.schedule);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={disabled}>
          Change…
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[560px]">
        {view === "schedule" ? (
          <>
            <DialogHeader className="text-left">
              <DialogTitle className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Back"
                  onClick={() => setView("main")}
                  className="-ml-1.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-white/[0.06] hover:text-foreground"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                Wake schedule
              </DialogTitle>
              <DialogDescription>When the pod sends “next?” while it is idle.</DialogDescription>
            </DialogHeader>
            <ScheduleEditor value={schedDraft} onChange={setSchedDraft} />
            <DialogFooter>
              <Button variant="ghost" size="sm" onClick={() => setView("main")}>
                Back
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  setDraft((d) => ({ ...d, schedule: schedDraft }));
                  setView("main");
                }}
              >
                Done
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Agentic behavior</DialogTitle>
              <DialogDescription>How much this pod does on its own while you&apos;re away.</DialogDescription>
            </DialogHeader>

            <div>
              <div className={ROW}>
                <Toggle
                  id="agentic-hold"
                  checked={draft.hold}
                  onChange={(hold) => setDraft((d) => ({ ...d, hold }))}
                  label="Relentless"
                  hint="Won't stop while there is work to do"
                  disabled={saving}
                />
              </div>

              <div className={ROW}>
                <Toggle
                  id="agentic-wake"
                  checked={draft.wake}
                  onChange={(wake) => setDraft((d) => ({ ...d, wake }))}
                  label="Wake to work"
                  hint="When the pod is idle, it sends “next?” so work continues."
                  disabled={saving}
                />
                <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 text-[12.5px]" data-testid="wake-summary">
                    <div className="font-medium text-foreground">{when}</div>
                    <div className="text-muted-foreground">{steps}</div>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={saving}
                    onClick={() => {
                      setSchedDraft(draft.schedule);
                      setView("schedule");
                    }}
                  >
                    Edit schedule…
                  </Button>
                </div>
                {/* Waking a pod that is not held gets exactly one piece of work: it wakes, does that,
                    and stops. A note, not a hard dependency: legitimate, just rarely intended. */}
                {draft.wake && !draft.hold && (
                  <div
                    role="note"
                    className="mt-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[12.5px] text-warning"
                  >
                    The pod will wake, do one thing, then stop. Turn on Relentless so it keeps working.
                  </div>
                )}
              </div>

              <div className={ROW}>
                <div className={LABEL}>Unanswered questions</div>
                <div className={HINT}>When the pod asks you something and you don&apos;t reply.</div>
                <QuestionsPicker
                  value={draft.questions}
                  onChange={(questions) => setDraft((d) => ({ ...d, questions }))}
                  disabled={saving}
                />
                {draft.questions.mode === "pick" && (
                  <div
                    role="note"
                    className="mt-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[12.5px] text-warning"
                  >
                    Claude will act on its own suggestions without you. Questions about pushing, deploying, deleting,
                    spending or publishing are never auto-answered — they go to your asks list.
                  </div>
                )}
              </div>
            </div>

            <DialogFooter>
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)} disabled={saving}>
                Cancel
              </Button>
              {/* DEFAULT (blue): a dialog's primary confirm is blue across the app (ui-patterns.md). */}
              <Button pending={saving} pendingLabel="Saving…" size="sm" onClick={save} disabled={saving}>
                Save
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
