"use client";

import { useState } from "react";
import { Copy, Check, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { copyText } from "@/lib/clipboard";
import { ORG_RC_ADMIN_URL } from "@/lib/agent-card-state";

const RC_GUIDE_URL = "https://code.claude.com/docs/en/remote-control";

/** The Connect step's "Claude Team / Enterprise" help (create-wizard-v1, owner-approved copy 2026-10-18;
 * since 2026-10-31 a link in the "Other ways to connect" footer): on those plans Remote Control is off
 * until an Owner of the Claude organization turns it on. Renders just the link + its window. */
export function TeamHelpDialog() {
  const [copied, setCopied] = useState(false);
  return (
        <Dialog>
          <DialogTrigger asChild>
            <button type="button" className="font-medium text-foreground underline underline-offset-2 hover:text-[var(--link-accent)]">
              Claude Team / Enterprise
            </button>
          </DialogTrigger>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Team or Enterprise account?</DialogTitle>
              <DialogDescription>
                On these plans, Remote Control is off until an Owner of your Claude organization turns it on. Your
                pod needs it, so you can use it from the Claude app.
              </DialogDescription>
            </DialogHeader>
            <ol className="flex flex-col gap-3 text-sm">
              <li className="flex gap-3">
                <StepNo n={1} />
                <div className="flex flex-col gap-2">
                  <span>An Owner opens Claude Code admin settings.</span>
                  <Button asChild size="sm" className="w-fit">
                    <a href={ORG_RC_ADMIN_URL} target="_blank" rel="noopener noreferrer">
                      <ExternalLink className="size-3.5" /> Open admin settings
                    </a>
                  </Button>
                </div>
              </li>
              <li className="flex gap-3">
                <StepNo n={2} />
                <span>
                  They switch on <strong>Remote Control</strong>.
                </span>
              </li>
              <li className="flex gap-3">
                <StepNo n={3} />
                <span>
                  Come back and sign in. Already signed in? Click <strong>Restore</strong> on the Claude card.
                </span>
              </li>
            </ol>
            <div className="flex flex-col gap-2.5 border-t border-border/60 pt-4 text-[13px] text-muted-foreground">
              <span>Not an Owner? Send them this link:</span>
              <Button
                variant="outline"
                size="sm"
                className="w-fit"
                onClick={async () => {
                  if (await copyText(ORG_RC_ADMIN_URL)) {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }
                }}
              >
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy link"}
              </Button>
              <span>
                Or sign in with a personal Claude <strong className="text-foreground">Pro</strong> or{" "}
                <strong className="text-foreground">Max</strong> account instead — it works right away.
              </span>
            </div>
            <DialogFooter className="flex-row items-center justify-between sm:justify-between">
              <a
                href={RC_GUIDE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[13px] text-[var(--link-accent)] hover:underline"
              >
                Anthropic&rsquo;s guide ↗
              </a>
              <DialogClose asChild>
                <Button size="sm">Got it</Button>
              </DialogClose>
            </DialogFooter>
          </DialogContent>
        </Dialog>
  );
}

function StepNo({ n }: { n: number }) {
  return (
    <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-primary/60 text-[12px] font-semibold text-primary">
      {n}
    </span>
  );
}
