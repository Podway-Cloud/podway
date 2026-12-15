import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, Fragment } from "react";
import { catalogIntro } from "../components/catalog-intro";

const html = (t?: string) => renderToStaticMarkup(createElement(Fragment, null, catalogIntro(t)));

describe("catalogIntro", () => {
  it("links Podway's Terms in an app's long description", () => {
    expect(html("Own devices only (Podway's Terms, section 4).")).toBe(
      'Own devices only (<a href="/terms" class="underline underline-offset-2">Podway&#x27;s Terms</a>, section 4).',
    );
  });
  it("leaves other descriptions as plain text, and empty as nothing", () => {
    expect(catalogIntro("Terms and conditions apply.")).toBe("Terms and conditions apply.");
    expect(catalogIntro("")).toBeUndefined();
    expect(catalogIntro(undefined)).toBeUndefined();
  });
});
