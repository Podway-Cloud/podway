import { describe, expect, it } from "vitest";
import { NightUpdateService, localDateHour, nightSummary, type BehindPod, type NightOwner } from "../src/night-update.js";

const owner: NightOwner = { id: "u", tz: "Asia/Jerusalem", name: "Itzhak", email: "o@x.io" };
const pod = (id: string, over: Partial<BehindPod> = {}): BehindPod => ({
  id, name: id, status: "running", autoUpdate: "inherit", t3Control: false, ...over,
});

/** An owner's run that is over at once. */
const ran = (started: string[], waiting: string[] = []) => ({ started, waiting, done: Promise.resolve(started) });
/** One pass, plus the emails that go out right after it (a run's email is sent when its batch ends). */
const sweep = async (svc: NightUpdateService) => {
  const r = await svc.sweep();
  await new Promise((res) => setTimeout(res, 0));
  return r;
};

function setup(at: string, behind: BehindPod[], started: string[]) {
  let now = new Date(at);
  const updates: string[] = [];
  const mails: { subject: string; paragraphs: unknown[] }[] = [];
  const svc = new NightUpdateService({
    listOwners: async () => [owner],
    behindPods: async () => behind,
    updateIdle: async (o) => (updates.push(o), ran(started)),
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
    expect(await sweep(t.svc)).toEqual([]); // outside the window
    t.setNow("2026-10-14T00:15:00Z"); // 03:15 local
    expect(await sweep(t.svc)).toEqual(["u"]);
    t.setNow("2026-10-14T01:30:00Z"); // 04:30 local, same night
    expect(await sweep(t.svc)).toEqual([]);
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
      updateIdle: async () => ran(["a"]),
      sendEmail: async (_to, _s, c) => void names.push(c.name),
      appUrl: "https://podway.io",
      now: () => new Date("2026-10-14T00:15:00Z"),
    });
    await sweep(svc);
    expect(names).toEqual(["Vels"]);
    const t = setup("2026-10-14T00:15:00Z", [pod("dev", { autoUpdate: "off" })], []);
    await sweep(t.svc);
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
        updateIdle: async (o) => (updates.push(o), ran([])),
        sendEmail: async (_to, subject) => void mails.push(subject),
        appUrl: "https://podway.io",
        now: () => now,
      });
    expect(await sweep(boot())).toEqual(["u"]);
    now = new Date("2026-10-14T01:10:00Z"); // 04:10 local, a fresh gateway after a deploy
    expect(await sweep(boot())).toEqual([]);
    expect(updates).toEqual(["u"]);
    expect(mails).toEqual(["Your pods were busy last night"]);
    expect(row.ranOn).toBe("2026-10-14");
    now = new Date("2026-10-15T00:30:00Z"); // next night runs again
    expect(await sweep(boot())).toEqual(["u"]);
  });

  it("skips the owner when another machine already claimed tonight", async () => {
    const updates: string[] = [];
    const svc = new NightUpdateService({
      listOwners: async () => [owner],
      markRan: async () => false,
      behindPods: async () => [pod("a")],
      updateIdle: async (o) => (updates.push(o), ran([])),
      sendEmail: async () => undefined,
      appUrl: "https://podway.io",
      now: () => new Date("2026-10-14T00:30:00Z"),
    });
    expect(await sweep(svc)).toEqual([]);
    expect(updates).toEqual([]);
  });

  it("does not run after 05:00 local", async () => {
    const t = setup("2026-10-14T02:30:00Z", [pod("a")], ["a"]); // 05:30 local
    expect(await sweep(t.svc)).toEqual([]);
    expect(t.updates).toEqual([]);
  });

  it("does nothing and sends nothing when no pod is behind", async () => {
    const t = setup("2026-10-14T00:15:00Z", [], []);
    expect(await sweep(t.svc)).toEqual(["u"]);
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

describe("night limits (2026-12-25)", () => {
  const NIGHT = "2026-10-14T00:15:00Z"; // 03:15 in Jerusalem

  it("emails when the batch has ENDED, names only what really updated, and never calls the rest busy or failed", async () => {
    const mails: { subject: string; paragraphs: unknown[] }[] = [];
    let end!: (ids: string[]) => void;
    const svc = new NightUpdateService({
      listOwners: async () => [owner],
      behindPods: async () => [pod("a"), pod("late"), pod("capped"), pod("busy")],
      updateIdle: async () => ({ started: ["a", "late"], waiting: ["capped"], done: new Promise<string[]>((r) => (end = r)) }),
      sendEmail: async (_to, subject, c) => void mails.push({ subject, paragraphs: c.paragraphs }),
      appUrl: "https://podway.io",
      now: () => new Date(NIGHT),
    });
    expect(await sweep(svc)).toEqual(["u"]);
    expect(mails).toEqual([]); // nothing is claimed while the updates still run
    end(["a"]);
    await sweep(svc);
    expect(mails).toEqual([
      {
        subject: "One of your pods updated overnight",
        paragraphs: [
          "We updated **a** to the latest version overnight.",
          "**busy** was busy, so we left it alone. We'll try again tonight.",
          "**late** and **capped** are still waiting for the update. We'll try again tonight.",
        ],
      },
    ]);
  });

  it("sends no email to an owner whose pods only wait for their turn", () => {
    expect(nightSummary([pod("a")], new Set(), { waiting: new Set(["a"]) })).toBeNull();
  });

  it("does not ask the agent of a pod that only waits for its turn to get ready", async () => {
    const skips: string[][] = [];
    const svc = new NightUpdateService({
      listOwners: async () => [owner],
      behindPods: async () => [pod("a"), pod("capped")],
      updateIdle: async () => ran(["a"], ["capped"]),
      askReady: async (_o, skip) => (skips.push(skip), []),
      sendEmail: async () => undefined,
      appUrl: "https://podway.io",
      now: () => new Date(NIGHT),
    });
    await sweep(svc);
    expect(skips).toEqual([["a", "capped"]]);
  });

  it("owners are read one after another, also when a second pass starts, and never after their window", async () => {
    let now = new Date(NIGHT);
    let inFlight = 0;
    let peak = 0;
    const read: string[] = [];
    const svc = new NightUpdateService({
      listOwners: async () => ["o1", "o2", "o3"].map((id) => ({ ...owner, id })),
      behindPods: async (id) => {
        peak = Math.max(peak, ++inFlight);
        await new Promise((r) => setTimeout(r, 20));
        inFlight--;
        read.push(id);
        if (id === "o2") now = new Date("2026-10-14T02:05:00Z"); // 05:05 local: this pass took too long
        return [];
      },
      updateIdle: async () => ran([]),
      sendEmail: async () => undefined,
      appUrl: "https://podway.io",
      now: () => now,
    });
    await Promise.all([svc.sweep(), svc.sweep()]);
    expect(peak).toBe(1);
    expect(read).toEqual(["o1", "o2"]);
  });

  it("gives the run the owner's local date and a mayStart that turns false at 05:00 local", async () => {
    let now = new Date(NIGHT);
    let run!: { night: string; mayStart: () => boolean };
    const svc = new NightUpdateService({
      listOwners: async () => [owner],
      behindPods: async () => [pod("a")],
      updateIdle: async (_o, r) => ((run = r), ran([])),
      sendEmail: async () => undefined,
      appUrl: "https://podway.io",
      now: () => now,
    });
    await sweep(svc);
    expect(run.night).toBe("2026-10-14");
    expect(run.mayStart()).toBe(true);
    now = new Date("2026-10-14T02:00:00Z"); // 05:00 local
    expect(run.mayStart()).toBe(false);
  });
});
