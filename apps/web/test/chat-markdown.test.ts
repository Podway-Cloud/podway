import { describe, it, expect, vi } from "vitest";
import * as React from "react";
import { isValidElement } from "react";

vi.stubGlobal("React", React); // the test transform compiles JSX with the classic runtime
const { inlineMd, mdBlocks } = await import("@/components/chat-markdown");

describe("chat markdown (owner, #613)", () => {
  it("groups lines into headings, lists, code and paragraphs — no blank lines needed", () => {
    const b = mdBlocks("## Ideas\nThree paths:\n- charters\n- lessons\n1. price\n2. insure\n```\nx = 1\n```\nDone.");
    expect(b.map((x) => x.kind)).toEqual(["h", "p", "ul", "ol", "pre", "p"]);
    expect(b[2]!.lines).toEqual(["charters", "lessons"]);
    expect(b[4]!.lines).toEqual(["x = 1"]);
  });
  it("links only http(s)/mailto; anything else stays plain text (no javascript: links)", () => {
    const ok = inlineMd("[log](https://example.com)").find(isValidElement) as { props: { href: string; rel: string } } | undefined;
    expect(ok?.props.href).toBe("https://example.com");
    expect(ok?.props.rel).toBe("noopener noreferrer");
    const bad = inlineMd("[x](javascript:alert(1))");
    expect(bad.some(isValidElement)).toBe(false);
  });
  it("never passes raw HTML through: a tag is plain text", () => {
    expect(inlineMd("<img src=x onerror=alert(1)>").every((n) => typeof n === "string")).toBe(true);
  });
});
