import { describe, expect, it, vi } from "vitest";
import type { Terminal, ILink } from "@xterm/xterm";
import { registerMultiRowLinkProvider, tapTarget, MarkedLinks } from "../lib/term-links";

/** Minimal fake Terminal: a buffer of plain-text rows + cols. `wrapped` marks
 *  rows xterm would flag as soft-wrap continuations of the row above. */
function fakeTerm(rows: string[], cols: number, wrapped: Set<number> = new Set()) {
  let provider: { provideLinks: (y: number, cb: (l: ILink[] | undefined) => void) => void };
  const term = {
    cols,
    buffer: {
      active: {
        getLine: (i: number) =>
          rows[i] === undefined
            ? undefined
            : {
                translateToString: () => rows[i],
                isWrapped: wrapped.has(i),
                length: cols,
                // Cell-accurate: astral chars (emoji) occupy 2 cells.
                getCell: (x: number) => {
                  let col = 0;
                  for (const ch of [...rows[i]]) {
                    const w = (ch.codePointAt(0) ?? 0) > 0xffff ? 2 : 1;
                    if (x >= col && x < col + w) return { getChars: () => ch, getWidth: () => w };
                    col += w;
                  }
                  return { getChars: () => "", getWidth: () => 1 };
                },
              },
      },
    },
    registerLinkProvider: (p: typeof provider) => {
      provider = p;
    },
  } as unknown as Terminal;
  const open = vi.fn();
  registerMultiRowLinkProvider(term, open);
  const linksAt = (row1: number) => {
    let out: ILink[] | undefined;
    provider.provideLinks(row1, (l) => (out = l));
    return out;
  };
  return { linksAt, open, term };
}

const COLS = 80;
// A claude-login-style URL drawn as three hard rows: two exactly-full-width
// rows + a short tail (the shape the Claude /login box actually produces).
const R1 = "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-8".slice(0, COLS);
const R2 = "8ed&scope=user%3Aprofile+user%3Ainference&code_challenge=abc123def456ghi789jklm".slice(0, COLS);
const R3 = "&code_challenge_method=S256&state=ENDMARKER";
const FULL = R1 + R2 + R3;

describe("registerMultiRowLinkProvider", () => {
  it("joins a TUI-drawn URL across rows and links every row to the full URL", () => {
    const { linksAt } = fakeTerm(["  Login", R1, R2, R3, "", "  Paste code >"], COLS);
    for (const row1 of [2, 3, 4]) {
      const links = linksAt(row1);
      expect(links, `row ${row1}`).toBeDefined();
      expect(links![0].text).toBe(FULL);
      expect(links![0].range.start.y).toBe(2);
      expect(links![0].range.end.y).toBe(4);
    }
  });

  it("joins a soft-wrapped URL (isWrapped tail) — the preview-URL case", () => {
    // A long preview URL xterm split at the edge: full first row + a short
    // continuation row flagged isWrapped. Both rows link to the whole URL.
    const head = ("https://curly-otter-9f3a.podway.site/app/dashboard?tab=" + "x".repeat(40)).slice(0, COLS);
    const tail = "&ref=share";
    const full = head + tail;
    const { linksAt } = fakeTerm(["Preview:", head, tail, "> "], COLS, new Set([2]));
    for (const row1 of [2, 3]) {
      const links = linksAt(row1);
      expect(links, `row ${row1}`).toBeDefined();
      expect(links![0].text).toBe(full);
      expect(links![0].range.start.y).toBe(2);
      expect(links![0].range.end.y).toBe(3);
    }
  });

  it("joins an emoji-prefixed URL that wrapped a few cells short (preview case)", () => {
    // A leading 🎮 (2 cells) + URL that wrapped mid-token, leaving a ragged edge —
    // the exact shape Claude Code drew the preview URL. Cell-accurate width + the
    // ragged-edge tolerance must still recognise row 1 as "full enough" to join.
    const head = "🎮https://right-crawdad-3990abc.podway.si"; // ~41 cells of 44
    const tail = "te";
    const { linksAt } = fakeTerm(["  ● Preview", head, tail, "> "], 44);
    for (const row1 of [2, 3]) {
      const links = linksAt(row1);
      expect(links, `row ${row1}`).toBeDefined();
      expect(links![0].text).toBe("https://right-crawdad-3990abc.podway.site");
    }
  });

  it("keeps ordinary single-row URLs intact", () => {
    const { linksAt } = fakeTerm(["see https://example.com/docs for info"], COLS);
    const links = linksAt(1);
    expect(links![0].text).toBe("https://example.com/docs");
    expect(links![0].range.start.y).toBe(1);
    expect(links![0].range.end.y).toBe(1);
  });

  it("does not absorb a following prose line", () => {
    const url = "https://example.com/x".padEnd(0, "");
    const fullRow = ("https://example.com/aaaa?" + "b=".repeat(60)).slice(0, COLS);
    const { linksAt } = fakeTerm([fullRow, "  Esc to cancel"], COLS);
    const links = linksAt(1);
    expect(links![0].text).toBe(fullRow);
    expect(links![0].range.end.y).toBe(1);
    expect(url).toBeTruthy();
  });

  // The Claude Code 2.1.x sign-in box on a phone (ogo.co.il dev, 2026-10-22): 43 cols, EVERY row
  // indented 2 spaces. The continuation test rejected the leading spaces, so only row 1
  // ("…/authorize?") linked → "Missing client_id parameter".
  const CLAUDE_URL =
    "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=mWMfPoJuC40KMQ_H-5iQZM2jj19Ge12MBXTyZFZHsi8&code_challenge_method=S256&state=-W72gnFI2VOrXkjbi6ECy6lOar056bZMdt3hEQI03gQ";
  const chunk = (s: string, n: number) => s.match(new RegExp(`.{1,${n}}`, "g"))!;
  const phoneRows = chunk(CLAUDE_URL, 39).map((r) => "  " + r);

  it("joins the INDENTED Claude sign-in URL (phone, 43 cols) from any row", () => {
    const rows = ["   Browser didn't open? Use the(c to", "   url below to sign in        copy)", "", ...phoneRows, "", "  Paste code here if prompted >"];
    const { linksAt } = fakeTerm(rows, 43);
    for (let i = 0; i < phoneRows.length; i++) {
      const links = linksAt(4 + i);
      expect(links, `row ${4 + i}`).toBeDefined();
      expect(links![0].text).toBe(CLAUDE_URL);
      expect(links![0].range.start).toEqual({ x: 3, y: 4 });
      expect(links![0].range.end.y).toBe(3 + phoneRows.length);
    }
  });

  it("offers NO link for a URL cut off by a scroll arrow (↓) — a truncated URL opens a wrong page", () => {
    const cut = [...phoneRows.slice(0, 2), phoneRows[2].slice(0, 41) + "↓"];
    const { linksAt } = fakeTerm(["", ...cut, ""], 43);
    for (const row1 of [2, 3, 4]) expect(linksAt(row1), `row ${row1}`).toBeUndefined();
  });

  it("activates with the complete URL", () => {
    const { linksAt, open } = fakeTerm([R1, R2, R3], COLS);
    const links = linksAt(2);
    links![0].activate({ button: 0 } as MouseEvent, links![0].text);
    expect(open).toHaveBeenCalledWith(FULL);
  });

  describe("tapTarget (one tap on a phone opens the link)", () => {
    const rows = ["", ...phoneRows, ""];
    it("a tap on ANY row of the indented URL opens the FULL URL", () => {
      const { term } = fakeTerm(rows, 43);
      for (let i = 0; i < phoneRows.length; i++) expect(tapTarget(term, 10, 1 + i, []), `row ${1 + i}`).toBe(CLAUDE_URL);
    });
    it("a tap beside the URL (the indent, a blank row) opens nothing", () => {
      const { term } = fakeTerm(rows, 43);
      expect(tapTarget(term, 0, 1, [])).toBeNull();
      expect(tapTarget(term, 10, 0, [])).toBeNull();
    });
    it("a box cut off by ↓ opens the full MARKED (OSC 8) URL the visible piece belongs to", () => {
      const cut = [...phoneRows.slice(0, 2), phoneRows[2].slice(0, 41) + "↓"];
      const { term } = fakeTerm(["", ...cut, ""], 43);
      expect(tapTarget(term, 10, 2, ["https://other.example/x", CLAUDE_URL])).toBe(CLAUDE_URL);
      // Unknown piece and no marked link → nothing (never a truncated URL).
      expect(tapTarget(term, 10, 2, [])).toBeNull();
    });
  });

  describe("MarkedLinks (OSC 8 positions, for a tap on a label)", () => {
    it("finds the url under a cell of its label, across rows; nothing outside", () => {
      const m = new MarkedLinks();
      m.record(";https://a.example/full", 4, 10); // open at (4,10)
      m.record(";", 6, 11); // label wrapped to the next row, closed before (6,11)
      expect(m.at(4, 10)).toBe("https://a.example/full");
      expect(m.at(40, 10)).toBe("https://a.example/full");
      expect(m.at(5, 11)).toBe("https://a.example/full");
      expect(m.at(6, 11)).toBeNull();
      expect(m.at(3, 10)).toBeNull();
      expect(m.urls()).toEqual(["https://a.example/full"]);
    });
    it("the newest link drawn at a cell wins (a TUI redraw)", () => {
      const m = new MarkedLinks();
      m.record(";https://old.example", 0, 1);
      m.record(";", 5, 1);
      m.record(";https://new.example", 0, 1);
      m.record(";", 5, 1);
      expect(m.at(2, 1)).toBe("https://new.example");
    });
    it("ignores non-http targets", () => {
      const m = new MarkedLinks();
      m.record(";file:///etc/passwd", 0, 1);
      m.record(";", 5, 1);
      expect(m.at(2, 1)).toBeNull();
    });
  });
});
