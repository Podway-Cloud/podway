"use client";

import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

const URL_SPLIT = /(https?:\/\/[^\s"'<>]+)/g;

/**
 * The terminal's recent output as plain, natively selectable text. A phone can't drag-select
 * inside a terminal canvas well; here long-press, the OS handles and Copy just work, and every
 * url is a real tappable link.
 */
export default function TermTextSheet({ text, onClose }: { text: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      {/* ph-no-capture: this sheet is a portal OUTSIDE .term-wrap, so replay recorded the terminal text here (22 Dec 2026). */}
      <DialogContent className="ph-no-capture flex max-h-[85dvh] w-[calc(100vw-24px)] max-w-2xl flex-col gap-3 p-4">
        <DialogHeader>
          <DialogTitle>Terminal text</DialogTitle>
          <DialogDescription>Long-press to select and copy. Links open on tap.</DialogDescription>
        </DialogHeader>
        <pre
          className="min-h-0 flex-1 overflow-auto rounded-md border border-border/60 bg-white/[0.02] p-3 font-mono text-[12.5px] leading-snug whitespace-pre-wrap break-all select-text"
          data-testid="term-text"
        >
          {text.split(URL_SPLIT).map((part, i) =>
            i % 2 ? (
              <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="text-sky-300 underline">
                {part}
              </a>
            ) : (
              part
            ),
          )}
        </pre>
        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            onClick={() =>
              void navigator.clipboard?.writeText(text).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1400);
              })
            }
          >
            {copied ? "Copied" : "Copy all"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
