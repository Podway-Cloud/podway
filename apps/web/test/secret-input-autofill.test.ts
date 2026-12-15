import { describe, it, expect } from "vitest";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as { React?: unknown }).React = React;
const { SecretInput } = await import("@/components/ui/secret-input");

// What browsers and password managers see. type="password" (owner, 2026-11-16 and 11-20) and then
// -webkit-text-security (iOS "Use Strong Password?", 11-22) each made the field a password field.
describe("SecretInput is never a password field", () => {
  for (const value of ["", "sk-typed"]) {
    it(`renders a font-masked text field with password-manager opt-outs (value ${JSON.stringify(value)})`, () => {
      const html = renderToStaticMarkup(createElement(SecretInput, { value, onChange: () => {}, id: "secret-0" }));
      expect(html).not.toMatch(/password/i);
      expect(html).not.toContain("text-security:");
      expect(html).toContain('type="text"');
      expect(html).toContain("secret-mask");
      for (const a of ['autocomplete="off"', 'data-bwignore="true"', 'data-1p-ignore="true"', 'data-lpignore="true"', 'data-form-type="other"', 'spellcheck="false"', 'autocapitalize="none"', 'autocorrect="off"'])
        expect(html.toLowerCase()).toContain(a);
    });
  }
});
