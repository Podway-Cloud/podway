/** The three views of a topic channel (owner, 2026-11-08: variant C "inbox"). */
export type ChatTab = "you" | "progress" | "chat";

/** Open on "For you" when something waits on the owner, else on "Progress". */
export function defaultChatTab(waiting: number): ChatTab {
  return waiting > 0 ? "you" : "progress";
}
