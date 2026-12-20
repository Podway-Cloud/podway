"use client";

import { useState, useTransition } from "react";
import { decideFreePodHold } from "@/lib/admin-free-pod-actions";
import { Button } from "@/components/ui/button";

/** Admin: a held free pod (lib/free-pod-risk.ts) — why it was held, and Approve (creates the pod) / Deny. */
export default function AdminFreePodHold({
  holdId,
  app,
  score,
  signals,
}: {
  holdId: number;
  app: string;
  score: number;
  signals: Record<string, number>;
}) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const decide = (approve: boolean) =>
    start(async () => {
      const res = await decideFreePodHold(holdId, approve);
      setMsg(res.ok ? { ok: true, text: approve ? "Approved: the pod is starting." : "Denied." } : { ok: false, text: res.error ?? "Failed." });
    });
  return (
    <div className="flex flex-col gap-2 text-[13px]" data-testid="free-pod-hold">
      <p>
        <span className="font-mono">{app}</span> · score {score}:{" "}
        <span className="text-muted-foreground">{Object.entries(signals).map(([k, v]) => `${k} +${v}`).join(", ")}</span>
      </p>
      <div className="flex items-center gap-2">
        <Button variant="outline" className="border-success/40 text-success hover:bg-success/10" disabled={pending || msg?.ok} onClick={() => decide(true)}>
          Approve
        </Button>
        <Button variant="outline" className="border-destructive/40 text-destructive hover:bg-destructive/10" disabled={pending || msg?.ok} onClick={() => decide(false)}>
          Deny
        </Button>
      </div>
      {msg && <p className={msg.ok ? "text-[12px] text-success" : "text-[12px] text-destructive"}>{msg.text}</p>}
    </div>
  );
}
