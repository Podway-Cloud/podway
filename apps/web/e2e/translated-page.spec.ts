import { test, expect, type Page } from "@playwright/test";
import { login, launchPod, scriptPodHealth, waitForHydrated } from "./helpers";

// PostHog, 2026-12: "Failed to execute 'removeChild' / 'insertBefore' on 'Node'" crashed the pod page and
// Settings for people who read Podway through the browser's translation (lib/translate-guard.ts).

/**
 * What Chrome's translation does to a page, and keeps doing to new text. "detach" is what Google's engine
 * really does (measured 2026-12-22): the text node is REPLACED by <font><font>…, the original is dropped.
 * "move" keeps the original node inside the wrapper, the shape other translators use.
 */
async function translatePage(page: Page, mode: "detach" | "move"): Promise<void> {
  await page.evaluate((mode) => {
    const wrap = (root: Node) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const texts: Text[] = [];
      while (walker.nextNode()) texts.push(walker.currentNode as Text);
      for (const t of texts) {
        const parent = t.parentElement;
        if (!parent || !t.nodeValue?.trim() || parent.closest("font,script,style,textarea,svg,code")) continue;
        const outer = document.createElement("font");
        const inner = outer.appendChild(document.createElement("font"));
        parent.replaceChild(outer, t);
        if (mode === "move") inner.append(t);
        else inner.textContent = t.nodeValue;
      }
    };
    wrap(document.body);
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes) if (n.isConnected) wrap(n.nodeType === Node.TEXT_NODE ? n.parentNode! : n);
    }).observe(document.body, { childList: true, subtree: true });
  }, mode);
  await expect(page.locator("font font").first()).toBeAttached();
}

for (const mode of ["detach", "move"] as const) {
  test(`a translated page survives React updating its text (${mode})`, async ({ page }) => {
    test.setTimeout(240_000);
    const crashes: string[] = [];
    const note = (text: string) => {
      if (/'(removeChild|insertBefore)' on 'Node'/.test(text)) crashes.push(text.slice(0, 200));
    };
    page.on("pageerror", (e) => note(e.message));
    page.on("console", (m) => note(m.text()));
    await login(page, "approved");
    const slug = await launchPod(page);

    // The pod page: live status changes, then every tab.
    await page.goto(`/dashboard/pods/${slug}`);
    const tabs = page.getByRole("tab");
    await expect(tabs.first()).toBeVisible({ timeout: 30_000 });
    await scriptPodHealth(slug, { agentStatus: "idle", agentBackgroundTasks: 1 });
    await expect(page.getByTestId("background-tasks")).toBeVisible({ timeout: 30_000 });
    await translatePage(page, mode);
    await scriptPodHealth(slug, { agentStatus: "working" });
    await expect(page.getByTestId("background-tasks")).toHaveCount(0, { timeout: 30_000 });
    for (let i = 0; i < (await tabs.count()); i++) {
      await tabs.nth(i).click();
      await expect(tabs.nth(i)).toHaveAttribute("aria-selected", "true");
    }
    expect(crashes, crashes.join("\n")).toEqual([]);

    // Settings → Updates: a switch whose text changes.
    await page.goto("/dashboard/settings/updates");
    const sw = page.getByRole("switch").first();
    await expect(sw).toBeVisible({ timeout: 30_000 });
    await translatePage(page, mode);
    const before = await sw.getAttribute("aria-checked");
    await sw.click();
    await expect(sw).not.toHaveAttribute("aria-checked", before ?? "");
    await sw.click();
    await expect(sw).toHaveAttribute("aria-checked", before ?? "");
    expect(crashes, crashes.join("\n")).toEqual([]);
    await expect(page.getByText("Something went wrong")).toHaveCount(0);
    await scriptPodHealth(slug, null);
  });
}

test("the guard acts on the wrapper that replaced the text, and leaves ordinary DOM calls alone", async ({ page }) => {
  await page.goto("/signin");
  const r = await page.evaluate(() => {
    const make = (html: string) => Object.assign(document.createElement("div"), { innerHTML: html });
    const gone = document.createTextNode("Working"); // the original, dropped by the translation
    const removed = make("<b>x</b><font><font>工作中</font></font>");
    removed.removeChild(gone);
    const inserted = make("<font><font>保存</font></font><i></i>");
    inserted.insertBefore(document.createElement("b"), gone);
    const moved = make("<font><font></font></font><font>other</font>");
    const text = moved.querySelector("font font")!.appendChild(document.createTextNode("Idle"));
    moved.removeChild(text);
    const two = make("<font>一</font><font>二</font>");
    two.removeChild(gone);
    const plain = make("<i></i><b></b>");
    plain.insertBefore(plain.lastChild!, plain.firstChild);
    plain.removeChild(plain.lastChild!);
    let cycle = "";
    try { plain.firstChild!.insertBefore(plain, null); } catch (e) { cycle = (e as Error).name; }
    return { removed: removed.innerHTML, inserted: inserted.innerHTML, moved: moved.innerHTML, two: two.innerHTML, plain: plain.innerHTML, cycle };
  });
  expect(r).toEqual({
    removed: "<b>x</b>",
    inserted: "<b></b><font><font>保存</font></font><i></i>",
    moved: "<font>other</font>",
    two: "<font>一</font><font>二</font>",
    plain: "<b></b>",
    cycle: "HierarchyRequestError",
  });
});

test("the pod page hydrates when minutes pass between the server's render and the browser's", async ({ page }) => {
  await login(page, "approved");
  const slug = await launchPod(page);
  // The server renders "active …" only once set-up is over; without it this test would prove nothing.
  await expect.poll(async () => /· active/.test((await (await page.request.get(`/dashboard/pods/${slug}`)).text()).replace(/<!-- -->/g, "")), { timeout: 30_000 }).toBe(true);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.clock.install({ time: new Date(Date.now() + 5 * 60_000) }); // "just now" → "5m ago"
  await page.goto(`/dashboard/pods/${slug}`);
  // A tab that answers a click = React has committed, so a mismatch would have been reported by now.
  const tab = page.getByRole("tab", { name: /settings/i });
  await waitForHydrated(tab);
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText(/· active /)).toBeVisible();
  expect(errors.filter((e) => /Hydration failed/.test(e))).toEqual([]);
});
