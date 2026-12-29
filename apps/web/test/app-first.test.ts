import { describe, expect, it } from "vitest";
import { deriveSetupStep, APP_WIZARD_STEPS } from "../lib/pod-onboarding";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import AppFirstLanding, { offerMoment, RETURN_VISIT_MS } from "../components/app-first-landing";
import { APP_JOBS } from "../lib/app-jobs";
import { AI_ADMIN_PLAN_LINE } from "../lib/pod-copy";

// App-first (owner, 2026-11-10): a cloud app pod opens on its running app; Claude is optional.
describe("app-first setup step", () => {
  const now = Date.parse("2026-11-10T12:00:00.000Z");
  const fresh = new Date(now - 60_000).toISOString();

  it("an app pod is READY as soon as it runs, with no Connect step", () => {
    expect(deriveSetupStep({ status: "running", authedAt: null, sessionUrl: null, createdAt: fresh, appFirst: true }, now)).toBe("ready");
    expect(deriveSetupStep({ status: "provisioning", authedAt: null, sessionUrl: null, createdAt: fresh, appFirst: true }, now)).toBe("creating");
  });

  it("a scratch pod (or self-host, where appFirst is never set) keeps the Connect step", () => {
    expect(deriveSetupStep({ status: "running", authedAt: null, sessionUrl: null, createdAt: fresh }, now)).toBe("login");
    expect(deriveSetupStep({ status: "running", authedAt: null, sessionUrl: null, createdAt: fresh, appFirst: false }, now)).toBe("login");
  });

  it("the app pod's bar is Name it → Build → Ready", () => {
    expect([...APP_WIZARD_STEPS]).toEqual(["configure", "creating", "ready"]);
  });
});

describe("the one gentle reminder", () => {
  const t0 = 1_000_000;
  it("first landing, then nothing on the same day, then ONE reminder on a later visit, then never", () => {
    const a = offerMoment(null, t0);
    expect(a.kind).toBe("first");
    const b = offerMoment(a.next, t0 + 60_000);
    expect(b.kind).toBe("none");
    const c = offerMoment(b.next, t0 + RETURN_VISIT_MS);
    expect(c.kind).toBe("reminder");
    expect(offerMoment(c.next, t0 + 3 * RETURN_VISIT_MS).kind).toBe("none");
  });
});

// The AI admin card (owner picked variant A, 2026-12-06): three real jobs per app, Connect, the plan line.
describe("the AI admin card", () => {
  const APPS = ["listmonk", "uptime-kuma", "ghost", "paperless-ngx", "actual-budget", "glance", "changedetection", "openclaw"];
  const land = (env: string, agentSignedIn: boolean, chatGpt = true) =>
    renderToStaticMarkup(
      createElement(AppFirstLanding, {
        slug: "s",
        appTitle: "TheApp",
        env,
        url: "https://x.example",
        onConnect: () => undefined,
        onConnectChatGpt: chatGpt ? () => undefined : undefined,
        guide: { firstStep: null, jobs: APP_JOBS[env] ?? null },
        agentSignedIn,
        openedBefore: true,
      }),
    );

  it("has three jobs, each with what you give it, for the 8 apps, in plain words", () => {
    for (const app of APPS) {
      const j = APP_JOBS[app]!;
      expect(j.jobs, app).toHaveLength(3);
      for (const { ask, give } of j.jobs) {
        expect(ask.length && give.length, `${app}: ${ask}`).toBeTruthy();
        // Rulebook: no em dashes; never promise a file upload the page cannot take.
        expect(`${ask} ${give}`, app).not.toMatch(/\u2014|upload (it|a|your)|attach/i);
      }
    }
    expect(APP_JOBS.openclaw!.note).toMatch(/model key/);
  });

  it("before sign-in: the jobs, Connect Claude and ChatGPT, the plan line and 'works the same without it'", () => {
    const html = land("listmonk", false);
    expect(html).toContain("Your AI admin, for the jobs that take an evening");
    expect(html).toContain("Import my subscriber list and sort it into lists.");
    expect(html).toContain("You give it: your list as a CSV: paste it, or a share link.");
    expect(html).toContain("Connect Claude…");
    expect(html).toContain("Connect ChatGPT…");
    expect(html).toContain(AI_ADMIN_PLAN_LINE);
    expect(AI_ADMIN_PLAN_LINE).toBe("Needs your own paid plan: Claude Pro or Max, or ChatGPT Plus, Pro or Business.");
    expect(html).toContain("Your TheApp works the same without it.");
    // "Already running for you" is the quiet strip BELOW the card now.
    expect(html.indexOf("ai-admin-card")).toBeLessThan(html.indexOf("Already running for you"));
  });

  it("without ChatGPT on this pod, the plan line names only Claude", () => {
    const html = land("listmonk", false, false);
    expect(html).not.toContain("Connect ChatGPT");
    expect(html).toContain("Needs your own paid plan: Claude Pro or Max.");
  });

  it("once an agent is signed in: no Connect, the jobs become copyable prompts", () => {
    const html = land("ghost", true);
    expect(html).toContain("Your AI admin is connected");
    expect(html).not.toContain("Connect Claude");
    expect(html).not.toContain(AI_ADMIN_PLAN_LINE);
    expect(html).toContain('aria-label="Copy: Bring my posts over from Substack."');
  });

  it("an app without jobs shows no AI card at all", () => {
    const html = land("vaultwarden", false);
    expect(html).not.toContain("ai-admin-card");
    expect(html).not.toContain("Connect Claude");
    expect(html).toContain("Already running for you");
  });
});

describe("deployLine", () => {
  it("turns the image pull into plain words and leaves other lines alone", async () => {
    const { deployLine } = await import("@/components/app-first-landing");
    expect(deployLine("Pulling hermes… 40s")).toBe("downloading the app… 40s");
    expect(deployLine("hermes is live")).toBe("hermes is live");
  });
});
