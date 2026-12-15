import type { Terminal } from "@xterm/xterm";

/**
 * The terminal's recent output as plain text — for the phone's "Text" sheet, where the OS's own
 * selection (long-press, handles, Copy) works. Soft-wrapped rows are rejoined into one line;
 * trailing spaces and trailing blank lines are dropped.
 */
export function terminalText(term: Pick<Terminal, "buffer">, maxRows = 400): string {
  const b = term.buffer.active;
  const out: string[] = [];
  for (let y = Math.max(0, b.length - maxRows); y < b.length; y++) {
    const line = b.getLine(y);
    if (!line) continue;
    const text = line.translateToString(true);
    if (line.isWrapped && out.length) out[out.length - 1] += text;
    else out.push(text);
  }
  while (out.length && out[out.length - 1].trim() === "") out.pop();
  return out.map((l) => l.trimEnd()).join("\n");
}
