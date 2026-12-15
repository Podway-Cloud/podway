"use client";

import { useState } from "react";
import { MessageCircle } from "lucide-react";
import { supportChatSession } from "@/lib/support-chat-actions";

type Chatwoot = {
  toggle: (state?: "open" | "close") => void;
  setUser: (id: string, u: { email: string; name: string; identifier_hash: string }) => void;
  setCustomAttributes: (a: Record<string, string | number>) => void;
};
type W = Window & {
  $chatwoot?: Chatwoot;
  chatwootSettings?: Record<string, unknown>;
  chatwootSDK?: { run: (o: { websiteToken: string; baseUrl: string }) => void };
};

/**
 * The sidebar's Support item (dashboard spec: "Support chat"). Chatwoot's SDK loads on the FIRST click
 * only, so no dashboard page pays for it; the user is identified with a server-made HMAC, and the
 * widget's own floating bubble stays hidden — this item is the one way in.
 */
export default function SupportChatButton({ onOpen }: { onOpen?: () => void }) {
  const [busy, setBusy] = useState(false);

  async function open() {
    onOpen?.();
    const w = window as W;
    if (w.$chatwoot) return w.$chatwoot.toggle("open");
    if (busy) return;
    setBusy(true);
    try {
      const s = await supportChatSession();
      if (!s) return;
      w.chatwootSettings = { hideMessageBubble: true, position: "right", type: "standard", darkMode: "auto" };
      window.addEventListener(
        "chatwoot:ready",
        () => {
          const cw = (window as W).$chatwoot;
          if (!cw) return;
          cw.setUser(s.user.id, { email: s.user.email, name: s.user.name, identifier_hash: s.user.identifierHash });
          cw.setCustomAttributes({ pods: s.pods });
          cw.toggle("open");
        },
        { once: true },
      );
      const script = document.createElement("script");
      script.src = `${s.url}/packs/js/sdk.js`;
      script.async = true;
      script.onload = () => (window as W).chatwootSDK?.run({ websiteToken: s.websiteToken, baseUrl: s.url });
      document.body.appendChild(script);
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      data-testid="support-chat"
      onClick={open}
      aria-busy={busy || undefined}
      className="mb-1 flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-[15px] text-muted-foreground transition-colors hover:text-foreground"
    >
      <MessageCircle className="size-4 shrink-0 opacity-70" aria-hidden />
      Support
    </button>
  );
}
