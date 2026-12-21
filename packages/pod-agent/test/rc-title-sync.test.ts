import { describe, it, expect, vi } from "vitest";
import { lastCustomTitle, titleToSet, syncRcTitles, type RcTitleSyncOptions } from "../src/rc-title-sync.js";

const ct = (t: string): string => JSON.stringify({ type: "custom-title", customTitle: t, sessionId: "x" });
const msg = JSON.stringify({ type: "user", message: { content: "hi" } });

describe("lastCustomTitle / titleToSet", () => {
  it("the last custom-title wins", () => {
    expect(lastCustomTitle([ct("podway dev"), msg, ct("podway dev 2"), msg].join("\n"))).toBe("podway dev 2");
  });
  it("none → the pod title", () => {
    expect(lastCustomTitle(msg)).toBeUndefined();
    expect(titleToSet("⏰ backup — podway job start", msg, "my pod")).toBe("my pod");
  });
  it("malformed lines are ignored", () => {
    expect(lastCustomTitle([ct("good"), '{"type":"custom-title","customTitle":"bro'].join("\n"))).toBe("good");
    expect(lastCustomTitle('{"type":"custom-title","customTitle":42}')).toBeUndefined();
  });
  it("a tail cut mid-line is ignored", () => {
    const cut = ct("old").slice(10); // the start of the tail lands mid-line
    expect(lastCustomTitle([cut, msg].join("\n"))).toBeUndefined();
    expect(lastCustomTitle([cut, ct("new")].join("\n"))).toBe("new");
  });
  it("sanitizes the desired title; equal (raw or sanitized) → null", () => {
    expect(titleToSet("x", ct("a\nb"), "pod")).toBe("a b");
    expect(titleToSet("same", ct("same"), "pod")).toBeNull();
    const long = "t".repeat(80);
    expect(titleToSet(long, ct(long), "pod")).toBeNull(); // never truncate an owner's long title
  });
});

function harness(over: Partial<RcTitleSyncOptions> = {}, getRes: () => Promise<Response> = async () => Response.json({ response_shape: { title: "⏰ job — podway job start" } })) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return init?.method === "PATCH" ? new Response("{}") : getRes();
  }) as unknown as typeof fetch;
  const logs: [string, Record<string, unknown>][] = [];
  const opts: RcTitleSyncOptions = {
    sessions: [{ bridgeSessionId: "session_01ABC", transcript: "/t.jsonl" }],
    podTitle: "my pod",
    token: "tok",
    log: (e, d) => logs.push([e, d]),
    failed: new Set(),
    fetchImpl,
    readTailImpl: () => [msg, ct("podway dev 2")].join("\n"),
    env: {},
    ...over,
  };
  return { opts, calls, logs };
}

describe("syncRcTitles", () => {
  it("differs → one PATCH with the right URL, headers and body", async () => {
    const h = harness();
    await syncRcTitles(h.opts);
    expect(h.calls.map((c) => c.url)).toEqual([
      "https://api.anthropic.com/v1/code/sessions/cse_01ABC",
      "https://api.anthropic.com/v1/sessions/cse_01ABC",
    ]);
    const patch = h.calls[1].init!;
    expect(patch.method).toBe("PATCH");
    expect(JSON.parse(String(patch.body))).toEqual({ title: "podway dev 2" });
    expect(patch.headers).toMatchObject({
      authorization: "Bearer tok",
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "ccr-byoc-2025-07-29",
      "content-type": "application/json",
    });
    expect(h.logs).toEqual([["rc_title_synced", { from: "⏰ job — podway job start", to: "podway dev 2" }]]);
  });

  it("equal → no PATCH", async () => {
    const h = harness({}, async () => Response.json({ response_shape: { title: "podway dev 2" } }));
    await syncRcTitles(h.opts);
    expect(h.calls).toHaveLength(1);
    expect(h.logs).toEqual([]);
  });

  it.each([
    ["401", async () => new Response("no", { status: 401 }), "get_401"],
    ["500", async () => new Response("no", { status: 500 }), "get_500"],
    ["network error", async () => { throw new TypeError("fetch failed"); }, "network"],
    ["bad JSON", async () => new Response("<html>"), "get_bad_json"],
    ["no title", async () => Response.json({ other: 1 }), "get_no_title"],
  ])("GET %s → no PATCH, no throw, logged once", async (_n, getRes, kind) => {
    const h = harness({}, getRes as () => Promise<Response>);
    await syncRcTitles(h.opts);
    await syncRcTitles(h.opts);
    expect(h.calls.every((c) => c.init?.method !== "PATCH")).toBe(true);
    expect(h.logs).toEqual([["rc_title_sync_failed", { kind }]]);
  });

  it("no live RC session or no token → no fetch at all", async () => {
    const a = harness({ sessions: [] });
    await syncRcTitles(a.opts);
    const b = harness({ token: undefined });
    await syncRcTitles(b.opts);
    expect(a.calls.length + b.calls.length).toBe(0);
  });

  it("kill switch PODWAY_RC_TITLE_SYNC=0 → no fetch", async () => {
    const h = harness({ env: { PODWAY_RC_TITLE_SYNC: "0" } });
    await syncRcTitles(h.opts);
    expect(h.calls).toHaveLength(0);
  });
});
