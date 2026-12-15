import { describe, expect, it } from "vitest";
import { viewportInsets } from "@/lib/use-visual-viewport";
import { opensNameStep } from "@/lib/keyboard-handoff";

describe("viewportInsets (repo sheet above the iOS keyboard)", () => {
  it("no keyboard: nothing eaten, the full height is visible", () => {
    expect(viewportInsets(844, 844, 0)).toEqual({ bottom: 0, height: 844 });
  });
  it("keyboard open: the sheet's bottom sits on the keyboard, height is what's above it", () => {
    expect(viewportInsets(844, 508, 0)).toEqual({ bottom: 336, height: 508 });
  });
  it("iOS scrolled the layout viewport: the offset is not counted as keyboard", () => {
    expect(viewportInsets(844, 508, 120)).toEqual({ bottom: 216, height: 508 });
  });
  it("never negative (pinch-zoom/rounding)", () => {
    expect(viewportInsets(844, 860.4, 0).bottom).toBe(0);
  });
});

describe("opensNameStep (which taps prime the keyboard)", () => {
  const o = "https://podway.cloud";
  const u = (p: string) => new URL(p, o);
  it("the dashboard wizard and the signed-out /start wizard", () => {
    expect(opensNameStep(u("/dashboard/pods/new?env=byo-project"), o)).toBe(true);
    expect(opensNameStep(u("/start?app=byo-project&ref=x"), o)).toBe(true);
  });
  it("not the gallery, not a wizard without an app, not another origin", () => {
    expect(opensNameStep(u("/dashboard/create?all=1"), o)).toBe(false);
    expect(opensNameStep(u("/dashboard/pods/new"), o)).toBe(false);
    expect(opensNameStep(u("/start"), o)).toBe(false);
    expect(opensNameStep(new URL("https://evil.example/start?app=x"), o)).toBe(false);
  });
});
