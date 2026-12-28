import { test, expect } from "@playwright/test";

// The blog renderer is markdown-lite. The first how-to (2026-10-16) uses code blocks, a numbered
// list, **bold**, `code` and a link — before this, all of them showed as raw markdown symbols.
test("a blog post renders code blocks, numbered lists, bold, italic, inline code, links and FAQ markdown", async ({ page }) => {
  await page.goto("/blog/claude-code-vps-tmux-vs-podway");
  const article = page.locator("article");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Claude Code on a VPS with tmux vs Podway");
  await expect(page.getByText("Updated Nov 17, 2026", { exact: true })).toBeVisible();
  await expect(page.locator("main p").filter({ hasText: /^Itzhak, founder of Podway · Updated Nov 17, 2026 · \d+ min read$/ })).toBeVisible();
  // A fence nested under a list item renders dedented.
  await expect(article.locator("pre code").first()).toHaveText(/^tmux new -s claude\ncd ~\/your-project\nclaude remote-control$/);
  await expect(article.locator("ol > li")).toHaveCount(6);
  await expect(article.locator("strong", { hasText: "Sign in:" })).toBeVisible();
  await expect(article.locator("code", { hasText: "claude auth login" }).first()).toBeVisible();
  await expect(article.locator("em", { hasText: "Checked 21 Nov 2026" })).toBeVisible();
  await expect(article.getByRole("link", { name: "Podway", exact: true })).toHaveAttribute("href", "/agent-computer");
  await expect(article).not.toContainText("**");
  await expect(article).not.toContainText("```");
  await expect(page.getByRole("link", { name: "tmux alternatives" })).toHaveAttribute("href", "/blog/claude-code-tmux-alternative");
});

test("/agent-computer links the how-to under its FAQ", async ({ page }) => {
  await page.goto("/agent-computer");
  await expect(page.getByRole("link", { name: "running Claude Code on a server" })).toHaveAttribute(
    "href",
    "/blog/claude-code-vps-tmux-vs-podway",
  );
});

// Posts merged or removed in the 2026-11-17 rewrite redirect for good (next.config.mjs).
test("removed blog posts 301 to the post that replaced them", async ({ request }) => {
  const moved: Record<string, string> = {
    "claude-code-on-a-server": "claude-code-vps-tmux-vs-podway",
    "claude-scheduled-task-skipped-laptop-sleep": "claude-code-scheduled-tasks-overnight",
    "run-claude-code-in-the-cloud": "claude-code-cloud-sessions-vs-always-on-computer",
    "reach-your-coding-agent-from-your-phone": "approve-claude-code-permissions-from-phone",
  };
  const sitemap = await (await request.get("/sitemap.xml")).text();
  for (const [from, to] of Object.entries(moved)) {
    const r = await request.get(`/blog/${from}`, { maxRedirects: 0 });
    expect(r.status(), from).toBe(301);
    expect(r.headers()["location"], from).toMatch(new RegExp(`/blog/${to}$`));
    expect(sitemap, from).not.toContain(`/blog/${from}<`);
    expect(sitemap, to).toContain(`/blog/${to}<`);
  }
});

// GTM SEO audit (2026-10-25): one URL per page, the right social card per page, nothing indexable
// that is a flow, and every post leading to the product page.
test("SEO basics: canonical, og:url, noindex on /start and /signin, no trailing slash, post links", async ({ page, request }) => {
  const meta = async (path: string, sel: string, attr: string) => {
    await page.goto(path);
    return page.locator(sel).first().getAttribute(attr);
  };
  expect(await meta("/selfhost", 'link[rel="canonical"]', "href")).toBe("https://podway.io");
  expect(await meta("/agent-computer", 'meta[property="og:url"]', "content")).toBe("https://podway.io/agent-computer");
  expect(await meta("/start?app=uptime-kuma", 'meta[name="robots"]', "content")).toMatch(/noindex/);
  expect(await meta("/signin?next=/dashboard", 'meta[name="robots"]', "content")).toMatch(/noindex/);
  const r = await request.get("/blog/", { maxRedirects: 0 });
  expect(r.status()).toBe(308);
  expect(r.headers()["location"]).toMatch(/\/blog$/);
  // A Claude post with no nextStep of its own gets the category fallback at the end only: the pod page, with its ref.
  await page.goto("/blog/claude-code-vps-tmux-vs-podway");
  await expect(page.getByTestId("next-step-bottom").getByRole("link", { name: "See how a pod works" })).toHaveAttribute("href", "/agent-computer?ref=blog-claude-code-vps-tmux-vs-podway");
  await expect(page.getByTestId("next-step-top")).toHaveCount(0);
  const ld = await page.locator('script[type="application/ld+json"]').allTextContents();
  expect(ld.some((t) => t.includes('"BreadcrumbList"'))).toBe(true);
  const sitemap = await (await request.get("/sitemap.xml")).text();
  expect(sitemap).not.toContain("/selfhost<");
});

// Owner + GTM, 2026-12-06: 206 Google landings, 0 clicks. A post where an always-on computer is the fix shows ONE
// box right after the answer paragraph and again at the end; each click is measured (blog_cta_click) and the link
// carries ref=blog-<slug>.
test("a post shows its next step after the answer and at the end, and a click is tracked", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __clicks: unknown[] };
    w.__clicks = [];
    window.addEventListener("podway:track", (e) => {
      const d = (e as CustomEvent<{ event: string; props: Record<string, unknown> }>).detail;
      if (d.event === "blog_cta_click") w.__clicks.push(d.props);
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/blog/claude-code-login-headless-server");
  const href = "/agent-computer?ref=blog-claude-code-login-headless-server";
  const top = page.getByTestId("next-step-top");
  await expect(top.getByRole("link", { name: "Create my free pod" })).toHaveAttribute("href", href);
  await expect(top).toContainText("During early access, one Small pod is free.");
  // Right after the answer (the article's first paragraph).
  expect(await top.evaluate((el) => el.previousElementSibling === el.parentElement!.firstElementChild && el.previousElementSibling!.tagName)).toBe("P");
  await expect(page.getByTestId("next-step-bottom").getByRole("link", { name: "Create my free pod" })).toHaveAttribute("href", href);
  // Stay on this page to read the event: cancel the link's default before React sees it.
  await page.evaluate(() => window.addEventListener("click", (e) => e.preventDefault(), { capture: true }));
  await top.getByRole("link", { name: "Create my free pod" }).click();
  await page.getByTestId("next-step-bottom").getByRole("link", { name: "Create my free pod" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __clicks: unknown[] }).__clicks))
    .toEqual([
      { slug: "claude-code-login-headless-server", position: "top", target: "agent-computer" },
      { slug: "claude-code-login-headless-server", position: "bottom", target: "agent-computer" },
    ]);
});

// The next step is a real page load (not a client-side <Link> fetch), so proxy.ts stores the post's ref: before
// 2026-12-07 a click to /agent-computer or /host lost ref=blog-<slug> and the landing's own button stamped its ref.
test("clicking a next step keeps the post's ref as first touch", async ({ page, context }) => {
  await page.goto("/blog/claude-code-mac-sleep");
  await page.getByTestId("next-step-bottom").getByRole("link", { name: "Create my free pod" }).click();
  await page.waitForURL("**/agent-computer?ref=blog-claude-code-mac-sleep");
  expect((await context.cookies()).find((c) => c.name === "pw_ref")?.value).toBe("blog-claude-code-mac-sleep");
});

test("a low-fit post gets no top box, only its end step", async ({ page }) => {
  await page.goto("/blog/open-webui-web-search");
  await expect(page.getByTestId("next-step-top")).toHaveCount(0);
  await expect(page.getByTestId("next-step-bottom").getByRole("link", { name: "Start Open WebUI" })).toHaveAttribute("href", "/host/open-webui?ref=blog-open-webui-web-search");
});

// Design B (owner pick 2026-11-29): posts follow the landing theme toggle, and wide screens get an
// "On this page" rail whose highlight follows the reader.
test("a post follows the site theme toggle and has an On this page rail that tracks scroll", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/blog/paperless-ngx-ai");
  const root = page.locator("[data-landing-root]");
  await expect(root).toHaveCSS("background-color", "rgb(255, 255, 255)");
  const toggle = page.getByRole("button", { name: /^Switch to (dark|light) theme$/ });
  await expect(async () => {
    await toggle.click();
    await expect(root).toHaveAttribute("data-theme", "dark", { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(root).toHaveCSS("background-color", "rgb(11, 15, 17)");
  await page.reload();
  await expect(root).toHaveAttribute("data-theme", "dark");

  const rail = page.getByTestId("blog-rail");
  await expect(rail).toBeVisible();
  await expect(rail.getByRole("link", { name: "Start Paperless-ngx" })).toHaveAttribute("href", "/host/paperless-ngx?ref=blog-paperless-ngx-ai");
  const toc = rail.getByRole("navigation", { name: "On this page" });
  await expect(toc.getByRole("link")).toHaveCount(6);
  await expect(toc.getByRole("link", { name: "Turn it on" })).toHaveAttribute("href", "#turn-it-on");
  const current = toc.locator('a[aria-current="true"]');
  await expect(current).toHaveText("Turn it on");
  await page.locator("#three-things-to-know-first").evaluate((e) => e.scrollIntoView({ block: "start" }));
  await expect(current).toHaveText("Three things to know first");
  // The rail sticks: still on screen far down the page.
  await expect(toc).toBeInViewport();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(rail).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
