import { describe, it, expect } from "vitest";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Owner-approved update UI (2026-11-02): the Software row keeps ONE Update button, whatever the kind of
// update; the dialog (opened by it) names the kind. The dialog's content is covered by e2e/update.spec.ts.
(globalThis as { React?: unknown }).React = React;
const { UpdateAction, UPDATE_KIND } = await import("@/components/update-info-dialog");

const info = (kind: "quick" | "full") => ({
  kind,
  targetDigest: "t",
  currentDigest: "c",
  target: { alias: null, notes: null, summary: "Faster terminal", version: "0.8.78", sizeBytes: null, builtAt: null },
  current: { alias: null, notes: null, summary: null, version: "0.8.77", sizeBytes: null, builtAt: null },
});

describe("UpdateAction — the Software row's Update control", () => {
  for (const kind of ["quick", "full"] as const) {
    it(`is exactly one button labelled "Update" for a ${kind} update`, () => {
      const html = renderToStaticMarkup(createElement(UpdateAction, { info: info(kind), onConfirm: () => {} }));
      const buttons = html.match(/<button[\s\S]*?<\/button>/g) ?? [];
      expect(buttons).toHaveLength(1);
      // The label a reader sees: drop the aria-hidden in-flight label ("Updating…") the button reserves width for.
      const visible = buttons[0]!.replace(/<span[^>]*aria-hidden="true"[^>]*>[^<]*<\/span>/g, "").replace(/<[^>]+>/g, "");
      expect(visible).toBe("Update");
    });
  }
  it("names the two kinds as the owner approved", () => {
    expect(UPDATE_KIND.quick).toEqual({ label: "Quick · about 1–2 minutes", className: "text-success" });
    expect(UPDATE_KIND.full).toEqual({ label: "Full restart · about 1 minute", className: "text-warning" });
  });
});
