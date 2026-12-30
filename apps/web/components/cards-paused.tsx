"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { askCardsWork } from "@/lib/billing-actions";
import { track } from "@/lib/track";
import type { CardWaitFor } from "@/lib/pod-copy";

/** Stands where "Add card" was while nobody can save a card. The press puts the account on the list in
 * /admin/billing; the two events give "how many saw it" and "how many asked" (owner, 2026-12-30). */
export default function TellMeWhenCardsWork({ wanted, asked }: { wanted: CardWaitFor; asked: boolean }) {
  const [state, setState] = useState<"idle" | "saving" | "done" | "failed">(asked ? "done" : "idle");
  const shown = useRef(false);
  useEffect(() => {
    if (shown.current) return;
    shown.current = true;
    track("cards_paused_shown", { wanted });
  }, [wanted]);

  if (state === "done") {
    return <p role="status" className="text-[13px] text-success">Done. We&rsquo;ll email you when cards work.</p>;
  }
  return (
    <div className="flex flex-col gap-1">
      <Button
        variant="outline"
        size="sm"
        className="w-fit"
        pending={state === "saving"}
        pendingLabel="Saving…"
        onClick={async () => {
          setState("saving");
          const { ok } = await askCardsWork(wanted).catch(() => ({ ok: false }));
          if (ok) track("cards_wait_asked", { wanted });
          setState(ok ? "done" : "failed");
        }}
      >
        Tell me when cards work
      </Button>
      {state === "failed" && <p role="alert" className="text-[12.5px] text-destructive">That didn&rsquo;t save. Please try again.</p>}
    </div>
  );
}
