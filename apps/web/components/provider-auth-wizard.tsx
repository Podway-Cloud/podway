"use client";

import { useEffect } from "react";
import { BackRowAction } from "@/components/step-header";
import ClaudeSigninWizard from "@/components/claude-signin-wizard";
import type { AuthStep } from "@/lib/provider-auth-steps";

const PROVIDER_LABEL: Record<string, string> = { "claude-code": "Claude", codex: "Codex" };

/**
 * The ONE provider sign-in flow. Given an `AuthStep[]`, it runs each step in sequence with a stepper header, reusing the existing
 * per-provider wizards (embedded) as the step bodies — so cockpit sign-in and reconnect all render
 * through THIS, with no duplicated sign-in UI.
 *
 * `stepIndex` is owned by the caller (URL-backed via the cockpit, so a refresh mid-flow resumes). A step's
 * success calls onComplete → we advance, or finish (onDone) after the last one. The back button aborts the
 * whole flow (onCancel). `reconnect` applies to a subscription/device step whose login is dead (wipe+relogin).
 */
export default function ProviderAuthWizard({
  slug,
  name,
  steps,
  stepIndex,
  onStepIndex,
  onDone,
  onCancel,
  reconnect = false,
}: {
  slug: string;
  name: string | null;
  environmentName: string;
  steps: AuthStep[];
  stepIndex: number;
  onStepIndex: (i: number) => void;
  onDone: () => void;
  onCancel: () => void;
  reconnect?: boolean;
}) {
  const step = steps[stepIndex];
  // Defensive: an out-of-range / empty step list means the flow is already satisfied — finish cleanly.
  // onDone in an effect, never in the render body (calling a parent's setState during render is the
  // React anti-pattern the review flagged, #5).
  useEffect(() => {
    if (!step) onDone();
  }, [step, onDone]);
  if (!step) return null;
  const total = steps.length;
  const advance = () => (stepIndex + 1 < total ? onStepIndex(stepIndex + 1) : onDone());
  const signinMode = reconnect ? ("reconnect" as const) : ("signin" as const);
  const body = <ClaudeSigninWizard slug={slug} agentId={step.provider} mode={signinMode} onComplete={advance} onClose={onCancel} />;

  // Same page shape as the set-up screens: "Cancel" on the ← Dashboard row, the pod's name, then the
  // step's title + hint and its body (owner, 2026-10-18: reconnect follows the new Connect screen).
  return (
    <div className="flex flex-col gap-4">
      <BackRowAction>
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex shrink-0 items-center text-[13px] text-muted-foreground hover:text-foreground"
        >
          Cancel
        </button>
      </BackRowAction>
      <h1 className="truncate text-xl font-bold tracking-tight">{name?.trim() || slug}</h1>

      {total > 1 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12.5px]">
          {steps.map((s, i) => (
            <span
              key={`${s.provider}-${s.kind}`}
              className={`inline-flex items-center gap-1.5 ${
                i === stepIndex ? "font-semibold text-foreground" : i < stepIndex ? "text-success" : "text-muted-foreground/70"
              }`}
            >
              <span
                aria-hidden
                className={`size-1.5 rounded-full ${
                  i === stepIndex ? "bg-warning" : i < stepIndex ? "bg-success" : "bg-muted-foreground/40"
                }`}
              />
              {PROVIDER_LABEL[s.provider] ?? s.provider}
              {i < stepIndex ? " ✓" : ""}
            </span>
          ))}
        </div>
      )}

      {/* Claude's and Codex's Connect render their own title, plan line and (on reconnect) the interrupt
          warning — a second header here doubled all three (owner, 2026-11-11). */}
      {body}
    </div>
  );
}
