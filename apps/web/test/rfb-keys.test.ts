import { describe, it, expect } from "vitest";
import { XK, editKeys, isPasteShortcut, keysymFor, pasteKeys, remoteScreen, specialKeysym } from "../lib/rfb-keys";

describe("remote sign-in key mapping", () => {
  it("maps ASCII and Latin-1 1:1 and other characters to Unicode keysyms", () => {
    expect(keysymFor("a")).toBe(0x61);
    expect(keysymFor("@")).toBe(0x40);
    expect(keysymFor("é")).toBe(0xe9);
    expect(keysymFor("ж")).toBe(0x01000436);
  });
  it("types appended text and backspaces deleted text", () => {
    expect(editKeys("", "ab")).toEqual([0x61, 0x62]);
    expect(editKeys("abc", "ab")).toEqual([XK.BackSpace]);
    // autocorrect replacing a word: back to the common prefix, then the new tail
    expect(editKeys("teh", "the")).toEqual([XK.BackSpace, XK.BackSpace, 0x68, 0x65]);
    // a paste
    expect(editKeys("x", "x@y.com")).toEqual([..."@y.com"].map((c) => c.charCodeAt(0)));
  });
  it("maps Enter and Tab; ordinary keys are left to the input", () => {
    expect(specialKeysym("Enter")).toBe(XK.Return);
    expect(specialKeysym("Tab")).toBe(XK.Tab);
    expect(specialKeysym("a")).toBeNull();
    expect([XK.Return, XK.BackSpace, XK.Tab]).toEqual([0xff0d, 0xff08, 0xff09]);
  });
  it("Cmd+V / Ctrl+V is a paste (AltGr = Ctrl+Alt on Windows types a character, it is not)", () => {
    expect(isPasteShortcut({ key: "v", metaKey: true, ctrlKey: false, altKey: false })).toBe(true);
    expect(isPasteShortcut({ key: "v", metaKey: false, ctrlKey: true, altKey: false })).toBe(true);
    expect(isPasteShortcut({ key: "V", metaKey: false, ctrlKey: true, altKey: false })).toBe(true);
    expect(isPasteShortcut({ key: "v", metaKey: false, ctrlKey: false, altKey: false })).toBe(false);
    expect(isPasteShortcut({ key: "v", metaKey: false, ctrlKey: true, altKey: true })).toBe(false);
    expect(isPasteShortcut({ key: "c", metaKey: true, ctrlKey: false, altKey: false })).toBe(false);
  });
  it("types pasted text into the pod, line breaks and tabs as their keys", () => {
    expect(pasteKeys("p@ss")).toEqual([0x70, 0x40, 0x73, 0x73]);
    expect(pasteKeys("a\r\nb\tc\n")).toEqual([0x61, XK.Return, 0x62, XK.Tab, 0x63, XK.Return]);
  });
  it("sizes the remote screen to the viewer in device pixels, capped at 1280×1920", () => {
    // A 390-point phone: same pixels, but Chrome renders at a lower scale so its window is >= 500 DIPs wide.
    expect(remoteScreen(390, 600, 3)).toEqual({ w: 1170, h: 1800, s: 2.34 });
    expect(remoteScreen(390, 700, 3)).toEqual({ w: 1070, h: 1920, s: 2.14 });
    for (const [cw, ch, d] of [[390, 600, 3], [390, 700, 3], [375, 812, 3], [430, 932, 3]]) {
      const r = remoteScreen(cw, ch, d);
      expect(Math.round(r.w / r.s)).toBeGreaterThanOrEqual(500);
    }
    expect(remoteScreen(1000, 800, 2)).toEqual({ w: 1280, h: 1024, s: 1.28 });
    expect(remoteScreen(1600, 900, 1)).toEqual({ w: 1600, h: 900, s: 1 });
  });
});
