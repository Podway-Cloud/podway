import { describe, it, expect } from "vitest";
import { safeLang, safeTimeZone } from "../src/locale.js";

describe("remote sign-in locale validation", () => {
  it("accepts IANA zones and refuses anything that could steer a path or a shell", () => {
    for (const z of ["Europe/Berlin", "UTC", "America/Argentina/Buenos_Aires", "Etc/GMT+1", "America/Port-au-Prince"]) expect(safeTimeZone(z)).toBe(z);
    for (const z of ["../../etc/passwd", "/Europe/Berlin", "Europe/Berlin;rm", "Europe Berlin", "", "a".repeat(65), 42, null])
      expect(safeTimeZone(z)).toBeNull();
  });
  it("accepts BCP-47 tags and refuses the rest", () => {
    for (const l of ["en", "de-DE", "zh-Hant-TW", "es-419"]) expect(safeLang(l)).toBe(l);
    for (const l of ["e", "en_US", "en-US'", "--lang=x", "en-" + "a".repeat(40), "", undefined]) expect(safeLang(l)).toBeNull();
  });
});
