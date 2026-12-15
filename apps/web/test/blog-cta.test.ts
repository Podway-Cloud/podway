import { describe, it, expect, vi } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.stubGlobal("React", React); // the test transform compiles JSX with the classic runtime
const track = vi.fn();
vi.mock("@/lib/track", () => ({ track }));
const { BlogBody, bodyHeadings, headingId } = await import("@/components/blog-body");
const { NextStepLink, ctaTarget } = await import("@/components/blog-next-step");
const { getAllPosts, nextStepFor, withBlogRef } = await import("@/lib/blog");
const { hostApp } = await import("@/lib/host-pages");

// Owner + GTM, 2026-12-06: GTM's 7 "the computer must stay on" posts get a top box with the free-pod offer; the
// other top posts keep the agent's drafts, end-only where GTM called them low fit.
const GTM = [
  "claude-code-mac-sleep",
  "how-long-claude-code-runs-unattended",
  "claude-code-remote-control-disconnects",
  "claude-code-scheduled-tasks-overnight",
  "claude-dispatch-computer-must-stay-on",
  "claude-code-login-headless-server",
  "approve-claude-code-permissions-from-phone",
];
const LOW_FIT = ["claude-trusted-devices", "claude-code-remote-control-team-plan", "open-webui-openrouter", "open-webui-web-search"];
const OWN = [...GTM, ...LOW_FIT, "claude-code-tmux-alternative", "remote-control-not-available-in-this-environment"];
const post = (slug: string) => getAllPosts().find((p) => p.slug === slug)!;
const node = React.createElement("aside", { id: "NS" });
const renderWith = (body: string, before?: string) => renderToStaticMarkup(React.createElement(BlogBody, { body, insert: { before, node } }));

describe("blog next step", () => {
  it("GTM's posts: a top box with the free offer, leading to /agent-computer; low-fit posts: end only", () => {
    for (const slug of OWN) expect(post(slug).nextStep, slug).toBeDefined();
    for (const slug of GTM) {
      const s = nextStepFor(post(slug));
      expect([s.label, s.href, s.offer, s.noTop, s.before], slug).toEqual(["Create my free pod", `/agent-computer?ref=blog-${slug}`, true, undefined, undefined]);
    }
    for (const slug of LOW_FIT) expect(nextStepFor(post(slug)).noTop, slug).toBe(true);
    for (const slug of ["open-webui-openrouter", "open-webui-web-search"]) expect(nextStepFor(post(slug)).href, slug).toMatch(/^\/host\/open-webui\?/);
  });

  it("renders the top box right after the answer paragraph, or before the heading `before` names", () => {
    for (const slug of OWN.filter((s) => !post(s).nextStep!.noTop)) {
      const p = post(slug);
      const html = renderWith(p.body, p.nextStep!.before);
      expect(html.match(/id="NS"/g), slug).toHaveLength(1);
      if (p.nextStep!.before) {
        expect(bodyHeadings(p.body).map((h) => h.id), slug).toContain(headingId(p.nextStep!.before));
        expect(html, slug).toContain(`<aside id="NS"></aside><h2 id="${headingId(p.nextStep!.before)}"`);
      } else expect(html, slug).toMatch(/^<article[^>]*><p>[\s\S]*?<\/p><aside id="NS">/);
    }
    expect(renderWith("Answer.\n\n## A\n\nx\n\n## B", "B")).toContain('<aside id="NS"></aside><h2 id="b"');
    expect(renderWith("Answer.\n\n## A", "Nope")).toContain('<p>Answer.</p><aside id="NS"></aside><h2 id="a"');
    expect(renderWith("Answer only.")).not.toContain("NS");
  });

  it("every post's next step carries ref=blog-<slug>, on the button and the second app's button", () => {
    for (const p of getAllPosts()) {
      const s = nextStepFor(p);
      expect(s.href, p.slug).toMatch(new RegExp(`^/[^?]*\\?(.+&)?ref=blog-${p.slug}$`));
      if (s.alt) expect(s.alt.href, p.slug).toMatch(new RegExp(`[?&]ref=blog-${p.slug}$`));
      expect(s.title && s.text && s.label, p.slug).toBeTruthy();
    }
    expect(withBlogRef("/start?ref=x", "y")).toBe("/start?ref=x");
  });

  it("falls back by category, end only: an app post leads to its /host page, a Claude post to the pod page", () => {
    expect(nextStepFor(post("paperless-ngx-ai"))).toMatchObject({ href: "/host/paperless-ngx?ref=blog-paperless-ngx-ai", noTop: true });
    expect(nextStepFor(post("open-webui-vs-librechat")).href).toBe("/host/open-webui?ref=blog-open-webui-vs-librechat");
    expect(nextStepFor(post("claude-code-vps-tmux-vs-podway"))).toMatchObject({ href: "/agent-computer?ref=blog-claude-code-vps-tmux-vs-podway", noTop: true });
    for (const p of getAllPosts()) {
      const app = nextStepFor(p).href.match(/^\/host\/([\w-]+)/)?.[1];
      if (app) expect(hostApp(app), p.slug).toBeDefined();
    }
  });

  it("the drafts follow the content rulebook's hard bans", () => {
    for (const slug of OWN) {
      const s = post(slug).nextStep!;
      expect(`${s.title} ${s.text} ${s.label}`, slug).not.toMatch(/in a minute|restore|—|!|seamless|powerful|\bbest\b/i);
    }
  });

  it("a click reports blog_cta_click with the slug, position and target", () => {
    track.mockClear();
    const el = NextStepLink({ slug: "a-post", href: "/start?ref=blog-a-post", position: "top", children: "Go" }) as React.ReactElement<{ onClick: () => void; href: string }>;
    expect(el.props.href).toBe("/start?ref=blog-a-post");
    el.props.onClick();
    expect(track).toHaveBeenCalledWith("blog_cta_click", { slug: "a-post", position: "top", target: "start" }, { beacon: true });
    expect(["/agent-computer?ref=x", "/host/open-webui?ref=x"].map(ctaTarget)).toEqual(["agent-computer", "host"]);
  });
});
