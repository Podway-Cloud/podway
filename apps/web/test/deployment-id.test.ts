import { describe, it, expect } from "vitest";
import { resolveDeploymentId } from "../deployment-id.mjs";

describe("resolveDeploymentId — Next version-skew protection", () => {
  it("uses the commit passed in at build time", () => {
    expect(resolveDeploymentId({ NEXT_DEPLOYMENT_ID: " 53607a362367 ", NODE_ENV: "production" }, 1)).toBe("53607a362367");
  });
  it("a production build without it falls back to a timestamp — never empty", () => {
    expect(resolveDeploymentId({ NODE_ENV: "production" }, 1793952000000)).toBe("build-1793952000000");
    expect(resolveDeploymentId({ NEXT_DEPLOYMENT_ID: "", NODE_ENV: "production" }, 5)).toBe("build-5");
  });
  it("dev has none, so a dev-server restart does not reload every open tab", () => {
    expect(resolveDeploymentId({ NODE_ENV: "development" }, 1)).toBeUndefined();
  });
});

import { typing, mayReload, hasDraft } from "../components/deployment-watch";

describe("DeploymentWatch never reloads over a draft", () => {
  it("a focused field with text holds the reload; empty or no focus does not", () => {
    expect(typing({ tagName: "TEXTAREA", value: "half a chat message" })).toBe(true);
    expect(typing({ tagName: "DIV", isContentEditable: true, textContent: "notes" })).toBe(true);
    expect(typing({ tagName: "INPUT", value: "   " })).toBe(false);
    expect(typing({ tagName: "BUTTON" })).toBe(false);
    expect(typing(null)).toBe(false);
  });
});

describe("DeploymentWatch reloads a stale tab only when nobody is looking", () => {
  const quiet = { hidden: false, idleMs: 0, typing: false, dialogOpen: false };
  it("never while you are using a visible tab", () => {
    expect(mayReload(quiet)).toBe(false);
    expect(mayReload({ ...quiet, idleMs: 60_000 })).toBe(false);
  });
  it("a hidden tab reloads at once; a visible one after 2 min idle, unless typing or a dialog is open", () => {
    expect(mayReload({ ...quiet, hidden: true })).toBe(true);
    expect(mayReload({ ...quiet, idleMs: 120_000 })).toBe(true);
    expect(mayReload({ ...quiet, idleMs: 120_000, typing: true })).toBe(false);
    expect(mayReload({ ...quiet, idleMs: 120_000, dialogOpen: true })).toBe(false);
  });
});

describe("DeploymentWatch keeps a half-filled form across a tab switch (owner, 2026-11-20)", () => {
  const quiet = { hidden: true, idleMs: 0, typing: false, dialogOpen: false };
  const on = { isConnected: true };
  it("a typed field still holding text holds the reload, even while the tab is hidden", () => {
    const draft = hasDraft([{ ...on, type: "text", value: "OPENAI_API_KEY" }]);
    expect(draft).toBe(true);
    expect(mayReload({ ...quiet, draft })).toBe(false);
    expect(hasDraft([{ ...on, isContentEditable: true, textContent: "half a chat message" }])).toBe(true);
  });
  it("cleared, removed, read-only and non-text fields are not drafts", () => {
    expect(hasDraft([
      { ...on, type: "text", value: "  " },
      { isConnected: false, type: "text", value: "a removed row" },
      { ...on, type: "text", readOnly: true, value: "stored" },
      { ...on, type: "checkbox", value: "on" },
    ])).toBe(false);
    expect(hasDraft([])).toBe(false);
    expect(mayReload({ ...quiet, draft: false })).toBe(true);
  });
});
