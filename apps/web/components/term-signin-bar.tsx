"use client";

import { useState } from "react";
import { Copy, KeyRound, X } from "lucide-react";
import type { SignInLink } from "@/lib/sign-in-link";

/**
 * One big "Open sign-in link" button above the key bar while an agent waits for sign-in. On a
 * phone the agent's box is narrow and the keyboard covers half the screen, so the url wraps,
 * gets cut off (`↓`), and is hard to tap (ogo.co.il dev, 2026-10-22). This is a real <a>, so the
 * browser opens it from a genuine tap — no popup blocker. After Open, it offers to paste the code.
 */
export default function TermSignInBar({
  link,
  onDismiss,
  onPasteCode,
}: {
  link: SignInLink;
  onDismiss: () => void;
  onPasteCode: () => void;
}) {
  const [opened, setOpened] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <div className="term-signin" role="region" aria-label={`${link.agent} sign-in`}>
      <KeyRound className="term-signin-icon" aria-hidden />
      <span className="term-signin-text">
        {opened ? "Signed in? Paste the code" : `${link.agent} sign-in link`}
      </span>
      {opened ? (
        <button type="button" className="term-signin-primary" onClick={onPasteCode}>
          Paste code
        </button>
      ) : (
        <a
          className="term-signin-primary"
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => setOpened(true)}
        >
          Open
        </a>
      )}
      <button
        type="button"
        className="term-signin-icon-btn"
        aria-label={copied ? "Link copied" : "Copy link"}
        onClick={() => {
          void navigator.clipboard?.writeText(link.url).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          });
        }}
      >
        <Copy className="h-4 w-4" aria-hidden />
      </button>
      <button type="button" className="term-signin-icon-btn" aria-label="Dismiss" onClick={onDismiss}>
        <X className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}
