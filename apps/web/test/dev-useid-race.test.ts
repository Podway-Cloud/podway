import { describe, it, expect } from "vitest";
import { isDevUseIdRace } from "../e2e/helpers";

// The exact React warning captured on /dashboard/chat under `next dev --turbopack` (2026-11-05).
const HEAD =
  "A tree hydrated but some attributes of the server rendered HTML didn't match the client properties. This won't be patched up. This can happen if a SSR-ed Client Component used:\n\n- A server/client branch `if (typeof window !== 'undefined')`.\n\n%s%s https://react.dev/link/hydration-mismatch \n\n  ...\n";
const useIdOnly =
  HEAD +
  '                          <Primitive.button type="button" id="radix-_R_3..." aria-haspopup="menu" aria-expanded={false} ...>\n' +
  "                            <button\n" +
  '+                             id="radix-_R_3eitplb_"\n' +
  '-                             id="radix-_R_dqitplb_"\n' +
  '+                                     aria-controls="radix-_R_4nslritpesiitplb_-content-control"\n' +
  '-                                     aria-controls="radix-_R_ivinebn5riaitplb_-content-control"\n';

describe("isDevUseIdRace — the one dev-only hydration warning the e2e error guard skips", () => {
  it("skips a mismatch whose only differences are React useId values", () => {
    expect(isDevUseIdRace(useIdOnly)).toBe(true);
  });
  it("still reports a mismatch that also changes text, a class or a non-useId id", () => {
    expect(isDevUseIdRace(useIdOnly + "+                                     Settings\n")).toBe(false);
    expect(isDevUseIdRace(HEAD + '+   className="a"\n-   className="b"\n')).toBe(false);
    expect(isDevUseIdRace(HEAD + '+   id="pod-name"\n-   id="pod-title"\n')).toBe(false);
  });
  it("reports every other console error", () => {
    expect(isDevUseIdRace("Warning: Each child in a list should have a unique key")).toBe(false);
  });
});
