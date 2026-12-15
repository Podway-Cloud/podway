import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import LegacyThemePin, { LIGHT_DEFAULT_SINCE } from "@/components/legacy-theme-pin";

/** Light is the default theme for NEW accounts only (owner, 2026-10-27). An older account that never
 * chose a theme gets "podway" stored once, so the new default does not switch it to light. */
const render = (createdAt: string | null) => renderToStaticMarkup(createElement(LegacyThemePin, { createdAt }));

describe("LegacyThemePin", () => {
  it("pins podway for an account created before the switch", () => {
    const html = render("2026-09-01T10:00:00Z");
    expect(html).toContain("localStorage.setItem('podway-theme','podway')");
    expect(html).toContain("if(!localStorage.getItem('podway-theme'))"); // never overrides a chosen theme
  });

  it("renders nothing for a new account, or when the date is unknown", () => {
    expect(render(LIGHT_DEFAULT_SINCE)).toBe("");
    expect(render("2026-11-01T00:00:00Z")).toBe("");
    expect(render(null)).toBe("");
  });
});
