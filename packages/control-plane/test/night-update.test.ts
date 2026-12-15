import { describe, expect, it } from "vitest";
import { NightUpdateService, localDateHour, nightSummary, type BehindPod, type NightOwner } from "../src/night-update.js";

const owner: NightOwner = { id: "u", tz: "Asia/Jerusalem", name: "Itzhak", email: "o@x.io" };
const pod = (id: string, over: Partial<BehindPod> = {}): BehindPod => ({
  id, name: id, status: "running", autoUpdate: "inherit", t3Control: false, ...over,
});

function setup(at: string, behind: BehindPod[], started: string[]) {
  let now = new Date(at);
  const updates: string[] = [];
  const mails: { subject: string; paragraphs: unknown[] }[] = [];
  const svc = new NightUpdateService({
    listOwners: async () => [owner],
    behindPods: async () => behind,
    updateIdle: async (o) => (updates.push(o), started),
    sendEmail: async (_to, subject, c) => void mails.push({ subject, paragraphs: c.paragraphs }),
    appUrl: "https://podway.io",
    now: () => now,
  });
  return { svc, updates, mails, setNow: (s: string) => (now = new Date(s)) };
}

describe("night auto-update", () => {
  it("reads the owner's local hour", () => {
    expect(localDateHour(new Date("2026-10-14T00:30:00Z"), "Asia/Jerusalem")).toEqual({ date: "2026-10-14", hour: 3 });
    expect(localDateHour(new Date(), "Not/AZone")).toBeNull();
  });

  it("runs once a night inside 03:00–05:00 local, then emails what updated and what was skipped", async () => {
    const t = setup("2026-10-13T21:00:00Z", [pod("a"), pod("b", { autoUpdate: "off" })], ["a"]); // 00:00 local
    expect(await t.svc.sweep()).toEqual([]); // outside the window
    t.setNow("2026-10-14T00:15:00Z"); // 03:15 local
    expect(await t.svc.sweep()).toEqual(["u"]);
    t.setNow("2026-10-14T01:30:00Z"); // 04:30 local, same night
    expect(await t.svc.sweep()).toEqual([]);
    expect(t.updates).toEqual(["u"]);
    expect(t.mails).toHaveLength(1);
    expect(t.mails[0].subject).toBe("One of your pods updated overnight");
    expect(t.mails[0].paragraphs).toEqual([
      "We updated **a** to the latest version overnight.",
      "**b** has auto-update turned off, so it's yours to update when it suits you.",
    ]);
  });

  it("writes one sentence per reason, never promises a retry for an auto-update-off pod", () => {
    const behind = [
      pod("GTM"), pod("ops"), pod("t3tt"),
      pod("dev2"), pod("growth"), pod("afisha"),
      pod("dev", { autoUpdate: "off" }), pod("prod", { autoUpdate: "off" }),
      pod("g", { status: "suspended" }), pod("driven", { t3Control: true }),
    ];
    const s = nightSummary(behind, new Set(["GTM", "ops", "t3tt"]))!;
    expect(s.subject).toBe("3 of your pods updated overnight");
    expect(s.paragraphs).toEqual([
      "We updated **GTM**, **ops** and **t3tt** to the latest version overnight.",
      "**dev2**, **growth** and **afisha** were busy, so we left them alone. We'll try again tonight.",
      "**driven** is being driven by T3 Code, so we skipped it.",
      "**g** isn't running, so we skipped it.",
      "**dev** and **prod** have auto-update turned off, so they're yours to update when it suits you.",
    ]);
    expect(s.paragraphs.join(" ")).not.toMatch(/dev\*\*[^.]*try again/);
  });

  it("names a held pod's running job instead of calling it busy (afisha crawler, 2026-10-28)", () => {
    const s = nightSummary([pod("afisha", { hold: "nightly crawl" }), pod("b")], new Set(["b"]))!;
    expect(s.paragraphs).toEqual([
      "We updated **b** to the latest version overnight.",
      "**afisha** had a job running (nightly crawl), so we left it alone. We'll try again tonight.",
    ]);
    expect(nightSummary([pod("afisha", { hold: "crawl" })], new Set())!.subject).toBe("Your pods were busy last night");
  });

  it("all busy → one line; only never-touched pods behind → no email at all", () => {
    const allBusy = nightSummary([pod("a"), pod("b")], new Set())!;
    expect(allBusy.subject).toBe("Your pods were busy last night");
    expect(allBusy.paragraphs).toEqual(["All your pods were busy, so we didn't update any. We'll try again tonight."]);
    expect(nightSummary([pod("dev", { autoUpdate: "off" }), pod("g", { status: "suspended" })], new Set())).toBeNull();
  });

  it("greets by first name and sends no mail when only auto-update-off pods are behind", async () => {
    const names: (string | null | undefined)[] = [];
    const svc = new NightUpdateService({
      listOwners: async () => [{ ...owner, name: "Vels Lobak" }],
      behindPods: async () => [pod("a")],
      updateIdle: async () => ["a"],
      sendEmail: async (_to, _s, c) => void names.push(c.name),
      appUrl: "https://podway.io",
      now: () => new Date("2026-10-14T00:15:00Z"),
    });
    await svc.sweep();
    expect(names).toEqual(["Vels"]);
    const t = setup("2026-10-14T00:15:00Z", [pod("dev", { autoUpdate: "off" })], []);
    await t.svc.sweep();
    expect(t.mails).toEqual([]);
  });

  it("a restart inside the window does not run or email the owner again (persisted ran-on, 2026-11-15)", async () => {
    const row: { ranOn: string | null } = { ranOn: null }; // the user row, shared across "deploys"
    const updates: string[] = [];
    const mails: string[] = [];
    let now = new Date("2026-10-14T00:30:00Z"); // 03:30 local
    const boot = () =>
      new NightUpdateService({
        listOwners: async () => [{ ...owner, ranOn: row.ranOn }],
        markRan: async (_id, date) => (row.ranOn === date ? false : ((row.ranOn = date), true)),
        behindPods: async () => [pod("a")],
        updateIdle: async (o) => (updates.push(o), []),
        sendEmail: async (_to, subject) => void mails.push(subject),
        appUrl: "https://podway.io",
        now: () => now,
      });
    expect(await boot().sweep()).toEqual(["u"]);
    now = new Date("2026-10-14T01:10:00Z"); // 04:10 local, a fresh gateway after a deploy
    expect(await boot().sweep()).toEqual([]);
    expect(updates).toEqual(["u"]);
    expect(mails).toEqual(["Your pods were busy last night"]);
    expect(row.ranOn).toBe("2026-10-14");
    now = new Date("2026-10-15T00:30:00Z"); // next night runs again
    expect(await boot().sweep()).toEqual(["u"]);
  });

  it("skips the owner when another machine already claimed tonight", async () => {
    const updates: string[] = [];
    const svc = new NightUpdateService({
      listOwners: async () => [owner],
      markRan: async () => false,
      behindPods: async () => [pod("a")],
      updateIdle: async (o) => (updates.push(o), []),
      sendEmail: async () => undefined,
      appUrl: "https://podway.io",
      now: () => new Date("2026-10-14T00:30:00Z"),
    });
    expect(await svc.sweep()).toEqual([]);
    expect(updates).toEqual([]);
  });

  it("does not run after 05:00 local", async () => {
    const t = setup("2026-10-14T02:30:00Z", [pod("a")], ["a"]); // 05:30 local
    expect(await t.svc.sweep()).toEqual([]);
    expect(t.updates).toEqual([]);
  });

  it("does nothing and sends nothing when no pod is behind", async () => {
    const t = setup("2026-10-14T00:15:00Z", [], []);
    expect(await t.svc.sweep()).toEqual(["u"]);
    expect(t.updates).toEqual([]);
    expect(t.mails).toEqual([]);
  });
});

describe("night email when busy agents are asked to get ready (2026-10-18)", () => {
  it("says the agents were asked, and lists pods updated during the day when ready", () => {
    const s = nightSummary([pod("GTM"), pod("afisha"), pod("dev", { autoUpdate: "off" })], new Set(), {
      asked: true,
      readyUpdated: ["ogo.co.il growth"],
    })!;
    expect(s.subject).toBe("One of your pods updated");
    expect(s.paragraphs).toEqual([
      "Since yesterday, **ogo.co.il growth** updated when its agent was ready.",
      "**GTM** and **afisha** were busy, so we asked their agents to get ready. Each one updates at its next safe point.",
      "**dev** has auto-update turned off, so it's yours to update when it suits you.",
    ]);
  });

  it("all busy and asked → one line", () => {
    const s = nightSummary([pod("a")], new Set(), { asked: true })!;
    expect(s.paragraphs).toEqual(["All your pods were busy, so we asked their agents to get ready. Each one updates at its next safe point."]);
  });
});
