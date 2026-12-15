import { describe, expect, it } from "vitest";
import { DomainCertWatch, certProblem, notifyDomainLive, WARN_DAYS, type CertProbe } from "../src/domain-cert-watch.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 9, 12);

describe("custom-domain certificate watch", () => {
  it("a healthy certificate (renewed, > 14 days) is not a problem; close to expiry, expired or broken is", () => {
    expect(certProblem({ validTo: new Date(NOW + 60 * DAY) }, NOW)).toBeNull();
    expect(certProblem({ validTo: new Date(NOW + (WARN_DAYS - 1) * DAY) }, NOW)).toContain("expires in 13 days");
    expect(certProblem({ validTo: new Date(NOW - DAY) }, NOW)).toBe("its HTTPS certificate has expired");
    expect(certProblem({ error: "certificate has expired" }, NOW)).toContain("not working");
  });

  it("emails the owner at most once a day per domain, and forgets a fixed one", async () => {
    let t = NOW;
    let probe: CertProbe = { validTo: new Date(NOW + 3 * DAY) };
    const sent: string[] = [];
    const w = new DomainCertWatch({
      listActive: async () => [{ id: "d1", hostname: "shop.example.com", podId: "p1", ownerId: "u1" }],
      probe: async () => probe,
      owner: async () => ({ name: "Ada", email: "ada@x.com" }),
      sendEmail: async (_to, subject) => void sent.push(subject),
      appUrl: "https://podway.io",
      now: () => t,
    });
    await w.sweep();
    t += 3600_000;
    await w.sweep(); // an hour later: no repeat
    expect(sent).toEqual(["shop.example.com: HTTPS problem"]);
    t += DAY;
    await w.sweep(); // a day later: again
    expect(sent).toHaveLength(2);
    probe = { validTo: new Date(t + 80 * DAY) }; // renewed
    expect((await w.sweep()).warned).toEqual([]);
  });

  it("a restart while the certificate is broken does not re-send the same day (persisted warned-at)", async () => {
    const row: { warnedAt: Date | null } = { warnedAt: null }; // the custom_domains row, shared across "deploys"
    let t = NOW;
    let probe: CertProbe = { error: "certificate has expired" };
    const sent: string[] = [];
    const boot = () =>
      new DomainCertWatch({
        listActive: async () => [{ id: "d1", hostname: "shop.example.com", podId: "p1", ownerId: "u1", warnedAt: row.warnedAt }],
        claimWarn: async (_id, at) =>
          row.warnedAt && at.getTime() - row.warnedAt.getTime() < DAY ? false : ((row.warnedAt = at), true),
        clearWarn: async () => void (row.warnedAt = null),
        probe: async () => probe,
        owner: async () => ({ name: "Ada", email: "ada@x.com" }),
        sendEmail: async (_to, subject) => void sent.push(subject),
        appUrl: "https://podway.io",
        now: () => t,
      });
    await boot().sweep();
    t += 3600_000;
    expect((await boot().sweep()).warned).toEqual([]); // a fresh gateway an hour later: no repeat
    expect(sent).toHaveLength(1);
    t += DAY;
    await boot().sweep(); // a day later: again
    expect(sent).toHaveLength(2);
    probe = { validTo: new Date(t + 80 * DAY) }; // fixed → the mark is cleared
    await boot().sweep();
    expect(row.warnedAt).toBeNull();
  });

  it("skips the email when another machine already warned today", async () => {
    const sent: string[] = [];
    const w = new DomainCertWatch({
      listActive: async () => [{ id: "d1", hostname: "shop.example.com", podId: "p1", ownerId: "u1" }],
      claimWarn: async () => false,
      probe: async () => ({ error: "no certificate" }),
      owner: async () => ({ name: "Ada", email: "ada@x.com" }),
      sendEmail: async (_to, subject) => void sent.push(subject),
      appUrl: "https://podway.io",
      now: () => NOW,
    });
    expect((await w.sweep()).warned).toEqual([]);
    expect(sent).toEqual([]);
  });
});

describe("custom domain goes live", () => {
  const d = { id: "d1", hostname: "observatory.mgorsky.net", podId: "p1", ownerId: "u1" };
  it("emails the owner and messages the pod's agent once", async () => {
    const emails: { to: string; subject: string; url?: string; text: string }[] = [];
    const msgs: string[] = [];
    await notifyDomainLive(d, {
      owner: async () => ({ name: "Ada", email: "ada@x.com" }),
      podName: async () => "Observatory",
      sendEmail: async (to, subject, c) => void emails.push({ to, subject, url: c.button?.url, text: c.paragraphs.join(" ") }),
      sendPodMessage: async (podId, ownerId, body) => void msgs.push(`${podId}/${ownerId}: ${body}`),
      appUrl: "https://podway.io",
    });
    expect(emails).toEqual([
      { to: "ada@x.com", subject: "observatory.mgorsky.net is live", url: "https://podway.io/dashboard/pods/p1/domain", text: expect.stringContaining("serves Observatory over HTTPS") },
    ]);
    expect(msgs).toEqual([expect.stringMatching(/^p1\/u1: Your custom domain observatory\.mgorsky\.net is live/)]);
  });

  it("a failed pod message never stops the email", async () => {
    const emails: string[] = [];
    await notifyDomainLive(d, {
      owner: async () => ({ name: null, email: "ada@x.com" }),
      podName: async () => { throw new Error("db down"); },
      sendEmail: async (_to, subject) => void emails.push(subject),
      sendPodMessage: async () => { throw new Error("pod offline"); },
      appUrl: "https://podway.io",
    });
    expect(emails).toEqual(["observatory.mgorsky.net is live"]);
  });
});
