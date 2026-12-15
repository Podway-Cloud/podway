import { describe, expect, it } from "vitest";
import { signInLink } from "../lib/sign-in-link";

const CLAUDE =
  "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&state=abc";

describe("signInLink", () => {
  it("finds Claude's complete sign-in url, skipping other links", () => {
    expect(signInLink(["https://example.com/docs", CLAUDE])).toEqual({ url: CLAUDE, agent: "Claude" });
  });
  it("ignores a half-painted Claude url (no state yet)", () => {
    expect(signInLink([CLAUDE.replace("&state=abc", "")])).toBeNull();
  });
  it("finds Codex's sign-in url", () => {
    expect(signInLink(["https://auth.openai.com/codex/device"])).toEqual({ url: "https://auth.openai.com/codex/device", agent: "Codex" });
  });
  it("is not fooled by a lookalike host or a Remote Control session url", () => {
    expect(signInLink(["https://claude.com.evil.example/oauth?redirect_uri=x&state=y", "https://claude.ai/code/session_01abc"])).toBeNull();
  });
});

describe("signInLink with Claude Code 2.1.330's short link", () => {
  const SHORT = "https://claude.ai/oauth/authorize?z-hjJSk9ymIuZTlyabMPKOhdP8mDlbiZhBfQJ9gm0oFzo";
  it("finds the full short link", () => {
    expect(signInLink([SHORT])).toEqual({ url: SHORT, agent: "Claude" });
  });
  it("ignores a cut short link", () => {
    expect(signInLink([SHORT.slice(0, -6)])).toBeNull();
  });
});
