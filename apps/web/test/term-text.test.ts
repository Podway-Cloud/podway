import { describe, expect, it } from "vitest";
import { terminalText } from "../lib/term-text";

const fake = (rows: { t: string; w?: boolean }[]) =>
  ({
    buffer: {
      active: {
        length: rows.length,
        getLine: (y: number) => (rows[y] ? { translateToString: () => rows[y].t, isWrapped: !!rows[y].w } : undefined),
      },
    },
  }) as unknown as Parameters<typeof terminalText>[0];

describe("terminalText", () => {
  it("rejoins soft-wrapped rows, trims ends, drops trailing blank rows", () => {
    const t = fake([{ t: "$ echo hi   " }, { t: "hi" }, { t: "https://example.com/a" }, { t: "bc?x=1", w: true }, { t: "" }, { t: "   " }]);
    expect(terminalText(t)).toBe("$ echo hi\nhi\nhttps://example.com/abc?x=1");
  });
  it("keeps only the last maxRows rows", () => {
    const t = fake(Array.from({ length: 10 }, (_, i) => ({ t: `row${i}` })));
    expect(terminalText(t, 3)).toBe("row7\nrow8\nrow9");
  });
});
