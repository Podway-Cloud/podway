import { describe, it, expect } from "vitest";
import { boxMemTone } from "@/lib/box-capacity";

describe("boxMemTone — the Free RAM card colour", () => {
  it("full swap with no pressure and lots of free RAM is NOT an alarm (box, 2026-11-04)", () => {
    expect(boxMemTone(21_000 * 1.2, 0)).toBeUndefined();
  });
  it("the box waiting on memory is red at 10%, amber at 1%", () => {
    expect(boxMemTone(30_000, 12)).toBe("bad");
    expect(boxMemTone(30_000, 2)).toBe("warn");
  });
  it("low free RAM still colours it", () => {
    expect(boxMemTone(10 * 1024, 0)).toBe("bad");
    expect(boxMemTone(20 * 1024, 0)).toBe("warn");
  });
});
