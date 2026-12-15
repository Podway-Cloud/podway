import { test, expect } from "@playwright/test";
import { pinLandingArm } from "./helpers";

/**
 * The "how to get your free pod" video is the hero visual on both landings (each its own cut) (2026-12-14). Guards: it sits in the
 * hero next to the H1, keeps a 16:9 box on desktop and phone, never autoplays (it has a voiceover), keeps its
 * captions track off (captions are burned in), and fires `hero_video_play` once per page view on first play.
 */
const LANDINGS = [
  { landing: "main", path: "/", arm: "agent-computer" as const, h1: /a computer that never sleeps/, poster: "/video/free-pod-poster.jpg" },
  { landing: "selfhost", path: "/selfhost", arm: "selfhost" as const, h1: /Self-host anything/, poster: "/video/free-pod-selfhost-poster.jpg" },
];

for (const { landing, path, arm, h1, poster } of LANDINGS) {
  for (const width of [1280, 390]) {
    test(`${landing} landing hero video at ${width}px`, async ({ page, context, baseURL }) => {
      await pinLandingArm(context, baseURL!, arm);
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(() => {
        (window as unknown as { __tracked: unknown[] }).__tracked = [];
        window.addEventListener("podway:track", (e) =>
          (window as unknown as { __tracked: unknown[] }).__tracked.push((e as CustomEvent).detail),
        );
      });
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(h1);
      const video = page.getByTestId("hero-video");
      await expect(video).toBeVisible();
      await expect(video).toHaveAttribute("poster", poster);
      await expect(video).not.toHaveAttribute("autoplay", /.*/);

      const box = (await video.boundingBox())!;
      expect(Math.abs(box.width / box.height - 16 / 9)).toBeLessThan(0.03);
      expect(box.x + box.width).toBeLessThanOrEqual(width); // no horizontal overflow on phone

      const state = await video.evaluate((v: HTMLVideoElement) => ({ paused: v.paused, tracks: [...v.textTracks].map((t) => t.mode) }));
      expect(state.paused).toBe(true);
      expect(state.tracks).toEqual(["disabled"]);

      // Two plays, one event.
      await expect(async () => {
        await video.evaluate(async (v: HTMLVideoElement) => { v.muted = true; await v.play(); v.pause(); await v.play(); v.pause(); });
        const events = await page.evaluate(() => (window as unknown as { __tracked: { event: string }[] }).__tracked.filter((t) => t.event === "hero_video_play"));
        expect(events).toEqual([{ event: "hero_video_play", props: { landing } }]);
      }).toPass({ timeout: 15_000 });
    });
  }
}
