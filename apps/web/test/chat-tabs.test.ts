import { describe, it, expect } from "vitest";
import { defaultChatTab } from "@/lib/chat-tabs";

describe("Agents chat — the tab a channel opens on", () => {
  it("opens on 'For you' while something waits on the owner, else on 'Progress'", () => {
    expect(defaultChatTab(2)).toBe("you");
    expect(defaultChatTab(0)).toBe("progress");
  });
});
