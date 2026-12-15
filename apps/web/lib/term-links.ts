import type { Terminal, ILink } from "@xterm/xterm";

/**
 * Multi-row link detection for xterm — the FALLBACK for URLs a program prints as plain text.
 * (A program that marks its links with OSC 8, as Claude Code does, is handled by xterm's own
 * `linkHandler`, which always has the exact URL.)
 *
 * TUIs (the Claude /login box, for one) print long URLs as SEPARATE rows — hard line breaks,
 * not soft wrapping — so the stock web-links addon only ever linkifies the first row, and
 * clicking it opens a truncated URL.
 *
 * This rejoins them: a URL match that runs to the end of a full-width row absorbs following
 * rows while they consist purely of URL characters at the SAME indent as the URL (Claude
 * indents every row of its box by 2 — ogo.co.il dev, 2026-10-22). A short row ends the URL.
 * Hovering or tapping ANY row of the URL gives the whole thing. Single-row URLs work as usual.
 * A URL whose last row ends in a scroll arrow (`↓`, the box is cut off) is NOT offered: the
 * visible part is a truncated URL, which opens a wrong page.
 */

/** URL characters (RFC 3986 unreserved + reserved + `%`) — ASCII only, so `↓`/box glyphs end it. */
const URL_CHARS = "A-Za-z0-9\\-._~:/?#@!$&'*+,;=%\\[\\]";
const URL_RE = new RegExp(`https?:\\/\\/[${URL_CHARS}()]+`, "g");
/** A continuation row: optional indent, only URL characters, and maybe a scroll arrow (cut off). */
const CONT_RE = new RegExp(`^( *)([${URL_CHARS}()]+)([↓▼…]?)$`);
const SCHEME_RE = /https?:\/\//;

export interface RowSource {
  cols: number;
  text(row: number): string;
  wrapped(row: number): boolean;
  /** Used width of a row in CELLS (a double-width char counts 2). */
  usedCells(row: number): number;
}

export interface FoundLink {
  url: string;
  start: { col: number; row: number }; // 0-based
  end: { col: number; row: number }; // 0-based, inclusive end col
}

function sourceFor(term: Terminal): RowSource {
  const line = (row: number) => term.buffer.active.getLine(row);
  return {
    get cols() {
      return term.cols;
    },
    text: (row) => line(row)?.translateToString(true) ?? "",
    wrapped: (row) => line(row)?.isWrapped === true,
    usedCells: (row) => {
      const l = line(row);
      if (!l) return 0;
      if (typeof l.getCell !== "function") return l.translateToString(true).length; // test fallback
      for (let x = l.length - 1; x >= 0; x--) {
        const cell = l.getCell(x);
        const ch = cell?.getChars() ?? "";
        if (ch !== "" && ch !== " ") return x + Math.max(1, cell?.getWidth?.() ?? 1);
      }
      return 0;
    },
  };
}

/** Every URL that covers `row` (0-based), joined across hard- and soft-wrapped rows. */
export function linksCoveringRow(src: RowSource, row: number): FoundLink[] {
  // "Full enough that the URL wrapped here" — tolerant of a ragged edge (the next token didn't fit).
  const isFull = (r: number) => src.usedCells(r) >= src.cols * 0.7;
  const cont = (r: number) => {
    const m = CONT_RE.exec(src.text(r));
    return m && !SCHEME_RE.test(m[2]) ? { indent: m[1].length, body: m[2], cut: m[3] !== "" } : null;
  };

  // The row may be a continuation — walk up to the logical start: soft-wrapped rows join upward
  // unconditionally; TUI-drawn rows (no isWrapped flag) join while they look like URL continuations.
  let start = row;
  while (start > 0 && (src.wrapped(start) || (cont(start) && isFull(start - 1)))) start -= 1;

  const startText = src.text(start);
  const out: FoundLink[] = [];
  URL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = URL_RE.exec(startText))) {
    let url = m[0];
    let endRow = start;
    let endCol = m.index + m[0].length - 1;
    let cut = false;
    // Continuation rows sit at the URL's own indent when only spaces precede it (Claude's box);
    // otherwise (an emoji or text before the URL) they start at column 0.
    const indent = /^ *$/.test(startText.slice(0, m.index)) ? m.index : 0;
    // Absorb following rows while the URL runs to the end of a full row (hard-drawn, at that
    // indent) or the next row is a soft-wrap continuation.
    if (m.index + m[0].length === startText.length && (isFull(start) || src.wrapped(start + 1))) {
      for (let r = start + 1; ; r++) {
        const softWrapped = src.wrapped(r);
        const c = softWrapped ? null : cont(r);
        if (!softWrapped && !(c && c.indent === indent)) break;
        const body = softWrapped ? src.text(r) : c!.body;
        url += body;
        endRow = r;
        endCol = (softWrapped ? 0 : c!.indent) + body.length - 1;
        if (c?.cut) cut = true;
        if (cut || (softWrapped ? !src.wrapped(r + 1) : !isFull(r))) break; // last segment
      }
    }
    // A scroll arrow at the end = the box cut the URL off; the visible part is truncated.
    if (cut) continue;
    if (row >= start && row <= endRow) out.push({ url, start: { col: m.index, row: start }, end: { col: endCol, row: endRow } });
  }
  return out;
}

/** The URL at a buffer cell (0-based), or null — what a TAP on that cell should open. */
export function urlAtCell(term: Terminal, col: number, row: number): string | null {
  for (const l of linksCoveringRow(sourceFor(term), row)) {
    const after = row > l.start.row || col >= l.start.col;
    const before = row < l.end.row || col <= l.end.col;
    if (after && before) return l.url;
  }
  return null;
}

/** Where an OSC 8 link was drawn (absolute buffer rows, 0-based, inclusive). */
export interface MarkedRange {
  url: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Tracks OSC 8 links by screen position as they are parsed — xterm has no public "link at this
 * cell" API, and a phone tap has no hover. Feed it every OSC 8 payload with the cursor position.
 * The NEWEST range covering a cell wins (a TUI redraw re-emits its links in place).
 * ponytail: positions are not reflowed on resize; the app repaints on resize, which records anew.
 */
export class MarkedLinks {
  private ranges: MarkedRange[] = [];
  private open: { url: string; x: number; y: number } | null = null;
  constructor(private readonly cap = 300) {}

  /** `payload` = the OSC 8 data ("params;url"); x/y = cursor cell (absolute row). */
  record(payload: string, x: number, y: number): void {
    const url = payload.slice(payload.indexOf(";") + 1);
    if (this.open && (x !== this.open.x || y !== this.open.y)) {
      // Closing (or switching) — the link covered open → cell before the cursor.
      const end = x > 0 ? { x: x - 1, y } : { x: Number.MAX_SAFE_INTEGER, y: y - 1 };
      this.ranges.push({ url: this.open.url, x0: this.open.x, y0: this.open.y, x1: end.x, y1: end.y });
      if (this.ranges.length > this.cap) this.ranges.splice(0, this.ranges.length - this.cap);
    }
    this.open = /^https?:\/\//.test(url) ? { url, x, y } : null;
  }

  at(col: number, row: number): string | null {
    for (let i = this.ranges.length - 1; i >= 0; i--) {
      const r = this.ranges[i];
      const after = row > r.y0 || (row === r.y0 && col >= r.x0);
      const before = row < r.y1 || (row === r.y1 && col <= r.x1);
      if (after && before) return r.url;
    }
    return null;
  }

  /** Every distinct url, newest first. */
  urls(): string[] {
    return [...new Set(this.ranges.map((r) => r.url).reverse())];
  }
}

/** Pick the most specific known URL for a clicked/tapped fragment (the longest that contains it). */
export function resolveKnownUrl(fragment: string, known: readonly string[]): string | null {
  const hits = known.filter((u) => u.includes(fragment));
  return hits.sort((a, b) => b.length - a.length)[0] ?? null;
}

/**
 * What ONE tap at a buffer cell (0-based) opens: the joined URL under the finger; else — for a
 * box that cut its URL off (`↓`) — the full KNOWN url (OSC 8 links the program marked, links the
 * pod reported) containing the run of URL characters under the finger. Null = not a link; never
 * a truncated URL. Desktop hover needs a mouse; a phone has none, so taps resolve here.
 */
export function tapTarget(term: Terminal, col: number, row: number, known: readonly string[]): string | null {
  const direct = urlAtCell(term, col, row);
  if (direct) return resolveKnownUrl(direct, known) ?? direct;
  const text = sourceFor(term).text(row);
  const isUrlChar = (ch: string | undefined) => !!ch && new RegExp(`[${URL_CHARS}()]`).test(ch);
  if (!isUrlChar(text[col])) return null;
  let a = col;
  let b = col;
  while (isUrlChar(text[a - 1])) a--;
  while (isUrlChar(text[b + 1])) b++;
  const piece = text.slice(a, b + 1);
  return piece.length >= 8 ? resolveKnownUrl(piece, known) : null;
}

export function registerMultiRowLinkProvider(term: Terminal, open: (uri: string) => void): void {
  const src = sourceFor(term);
  term.registerLinkProvider({
    provideLinks(bufferLineNumber: number, callback: (links: ILink[] | undefined) => void) {
      const links: ILink[] = linksCoveringRow(src, bufferLineNumber - 1).map((l) => ({
        range: {
          start: { x: l.start.col + 1, y: l.start.row + 1 },
          end: { x: l.end.col + 1, y: l.end.row + 1 },
        },
        text: l.url,
        activate: (event: MouseEvent, text: string) => {
          if (event.button === 0) open(text);
        },
      }));
      callback(links.length ? links : undefined);
    },
  });
}
