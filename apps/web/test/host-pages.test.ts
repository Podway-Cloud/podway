import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { HOST_APPS, hostApp, hostFaqs, hostJsonLd, hostRuns, plainText, type HostApp, type HostSection } from "../lib/host-pages";
import { CLAUDE_PLAN_FAQ } from "../lib/claude-plan-faq";

// The per-app pages were removed once for being ~90% identical (openspec/specs/app-pages). These checks keep
// each page genuinely its own (v2): a 6-shot captioned gallery of real files, app-specific FAQ answers, 150+
// app-specific words, the version new pods start on, no fake ratings.
const repo = path.resolve(__dirname, "../../..");
const norm = (app: HostApp, s: string) => s.replaceAll(app.name, "APP").toLowerCase();
const words = (s: string) => s.split(/[^\p{L}\p{N}'-]+/u).filter(Boolean);

/** FAQ answers no other app shares (after swapping the app's name for a placeholder). */
function specificFaqs(app: HostApp) {
  const others = HOST_APPS.filter((o) => o !== app).flatMap((o) => o.faqs.map((f) => norm(o, f.a)));
  return app.faqs.filter((f) => !others.includes(norm(app, f.a)));
}

/** The app's own copy: sub, gallery captions, why, limits, alternatives, before-you-start, free-form sections and specific FAQs. */
function specificWords(app: HostApp) {
  const pts = [...app.why, ...app.limits].flatMap((p) => [p.title, p.body]);
  const alts = app.alternatives.flatMap((a) => [a.when, a.pick]);
  const cells = (b: HostSection["blocks"][number]) => (typeof b === "string" ? [b] : Array.isArray(b) ? b : [...b.head, ...b.rows.flat()]);
  const copy = [...(app.intro ?? []), ...(app.sections ?? []).flatMap((s) => [s.heading, ...s.blocks.flatMap(cells)])].map(plainText);
  return words([app.sub, ...app.gallery.map((g) => g.caption), ...pts, ...alts, ...app.before, ...copy, ...specificFaqs(app).flatMap((f) => [f.q, f.a])].join(" "));
}

describe("per-app hosting pages", () => {
  it("are exactly listmonk, vaultwarden, paperless-ngx, open-webui, librechat, anythingllm, openclaw, hermes-agent, uptime-kuma, checkmate, kroki, password-pusher and headscale", () => {
    expect(HOST_APPS.map((a) => a.slug)).toEqual(["listmonk", "vaultwarden", "paperless-ngx", "open-webui", "librechat", "anythingllm", "openclaw", "hermes-agent", "uptime-kuma", "checkmate", "kroki", "password-pusher", "headscale"]);
  });

  // Source scan (policy check): the landings are server components with CSS modules, so the test reads their
  // source. The host pages are checked at runtime through hostJsonLd below. One answer, every page (QA F13).
  it("answers 'Do I need a Claude plan?' with the one shared text on home, /business and /agent-computer", () => {
    for (const f of ["app/selfhost/selfhost-landing.tsx", "app/business/business-landing.tsx", "app/landing-agent-computer.tsx"]) {
      const src = readFileSync(path.join(repo, "apps/web", f), "utf8");
      expect(src, f).toMatch(/\bCLAUDE_PLAN_FAQ\b(?!")/);
      expect(src, f).not.toContain("Do I need a Claude plan");
    }
  });

  it("/apps/<slug> 301s exactly these slugs (next.config.mjs)", () => {
    const cfg = readFileSync(path.join(repo, "apps/web/next.config.mjs"), "utf8");
    const m = cfg.match(/source: "\/apps\/:slug\(([^)]+)\)", destination: "\/host\/:slug", statusCode: 301/);
    expect(m?.[1].split("|").sort()).toEqual(HOST_APPS.map((a) => a.slug).sort());
  });

  for (const app of HOST_APPS) {
    describe(app.slug, () => {
      it("is a real, visible app env with a matching size, logo and the version new pods start on", () => {
        const yaml = readFileSync(path.join(repo, "environments", app.slug, "podway.yaml"), "utf8");
        expect(yaml).toMatch(/^kind: app$/m);
        expect(yaml.match(/^minSize:\s*(\S+)/m)?.[1] ?? "mini").toBe(app.minSize);
        expect(existsSync(path.join(repo, "apps/web/public", app.logo))).toBe(true);
        // The setup pins the image as "<repo>:<tag>"; the page's license line names that tag.
        expect(yaml).toContain(`:${app.version}"`);
      });

      it("has a gallery of 6 captioned, distinct WebP shots that exist", () => {
        expect(app.gallery).toHaveLength(6);
        expect(new Set(app.gallery.map((g) => g.src)).size).toBe(6);
        for (const g of app.gallery) {
          expect(g.src).toMatch(new RegExp(`^/host/${app.slug}/[\\w-]+\\.webp$`));
          expect(existsSync(path.join(repo, "apps/web/public", g.src))).toBe(true);
          expect(g.caption.length).toBeGreaterThan(10);
          expect(g.alt.length).toBeGreaterThan(10);
        }
      });

      it("has at least 3 app-specific FAQ answers", () => {
        expect(specificFaqs(app).length).toBeGreaterThanOrEqual(3);
      });

      it("has 150+ words of its own", () => {
        expect(specificWords(app).length).toBeGreaterThanOrEqual(150);
      });

      it("has its own title and description, within search-result lengths", () => {
        expect(app.title).toContain(app.name);
        expect(app.title.length).toBeLessThanOrEqual(60);
        expect(app.description.length).toBeGreaterThan(100);
        expect(app.description.length).toBeLessThanOrEqual(170);
        expect(HOST_APPS.filter((o) => o.description === app.description)).toHaveLength(1);
      });

      it("JSON-LD: SoftwareApplication + BreadcrumbList + FAQPage matching the answers, no rating", () => {
        const ld = hostJsonLd(app);
        const json = JSON.stringify(ld);
        expect(json).not.toMatch(/aggregateRating|"Review"|ratingValue/i);
        const types = ld["@graph"].map((n) => n["@type"]);
        expect(types).toEqual(["SoftwareApplication", "BreadcrumbList", "FAQPage"]);
        const faq = ld["@graph"][2] as { mainEntity: { name: string; acceptedAnswer: { text: string } }[] };
        expect(faq.mainEntity.map((q) => [q.name, q.acceptedAnswer.text])).toEqual(hostFaqs(app).map((f) => [f.q, plainText(f.a)]));
        expect(faq.mainEntity.at(-1)).toEqual({ "@type": "Question", name: CLAUDE_PLAN_FAQ.q, acceptedAnswer: { "@type": "Answer", text: CLAUDE_PLAN_FAQ.a } });
        const sw = ld["@graph"][0] as { name: string; operatingSystem: string; offers: { price?: number }[] };
        expect(sw.name).toBe(app.name);
        expect(sw.operatingSystem).toBe("Web");
        expect(sw.offers[0].price).toBe(0);
      });

      it("makes no banned claims", () => {
        const all = JSON.stringify(app).toLowerCase();
        for (const banned of ["in a minute", "self-service restore", "without a claude plan", "hetzner", "stars", "rating", "word and excel files are converted"]) {
          expect(all).not.toContain(banned);
        }
      });
    });
  }

  it("every v2 page has its own AI admin line (what the optional admin does for THAT app)", () => {
    const v2 = HOST_APPS.filter((a) => !a.sections);
    for (const a of v2) expect(a.aiLine?.length ?? 0, a.slug).toBeGreaterThan(60);
    expect(new Set(v2.map((a) => a.aiLine)).size).toBe(v2.length);
  });

  it("OpenClaw: the owner-approved sections, its price from the env's minSize ($7), and the CTA to /start", () => {
    const oc = hostApp("openclaw")!;
    expect(oc.sections?.map((s) => s.heading)).toEqual(["What you need", "Is it safe?", "What does it cost?", "Why run it on Podway"]);
    expect(JSON.stringify(oc.sections)).toContain("Hosting starts at $7 a month");
    expect(oc.sections?.at(-1)?.cta).toBe("Start your OpenClaw");
  });

  it("Headscale: GTM's prose sections, the one-minor-at-a-time updates sentence (no HOLD left), exit nodes off", () => {
    const hs = hostApp("headscale")!;
    expect(hs.sections?.map((s) => s.heading)).toEqual(["Private access to your own apps", "Why people pick it", "What to know first", "Headscale or something else?", "Getting started", "How Podway runs it"]);
    expect(hs.sections?.at(-1)?.cta).toBe("Start my Headscale");
    const runs = (hs.sections?.at(-1)?.blocks as string[]).join(" ");
    expect(runs).toContain("one version at a time");
    expect(runs).toContain("snapshot (a restore point) before every step");
    expect(runs).toContain("Big new versions wait for you");
    const all = JSON.stringify(hs);
    expect(all).not.toMatch(/HOLD|\[dev|retake/i);
    expect(all).toContain("exit nodes are off");
    // The manifest flag the sentence describes.
    expect(readFileSync(path.join(repo, "environments/headscale/app.manifest"), "utf8")).toMatch(/^UPGRADE_MINOR_STEP=1$/m);
  });

  it("plainText drops code, link and bold marks", () => {
    expect(plainText("Run `x`, see [the FAQ](https://a.b/c) and **this**.")).toBe("Run x, see the FAQ and this.");
  });

  it("verified Podway facts: Vaultwarden sign-ups off + invite steps; Paperless has no Office conversion; majors wait", () => {
    const vw = hostApp("vaultwarden")!.before.join(" ");
    expect(vw).toMatch(/sign-ups are off/i);
    for (const step of ["ADMIN_TOKEN", "Secrets tab", "/admin", "invite your own email", "Create account"]) expect(vw).toContain(step);
    const pl = JSON.stringify(hostApp("paperless-ngx")).toLowerCase();
    expect(pl).toContain("word and excel files are not converted");
    for (const app of HOST_APPS) expect(hostRuns(app).join(" ")).toMatch(/Betas are skipped, and major versions.* are never automatic/);
  });
});
