import { readFileSync } from "node:fs";
import path from "node:path";

/** Width and height of a WebP in public/ (read from its RIFF header), so a blog figure gets the real aspect
 * ratio and no layout shift. Falls back to the 1600×950 gallery size if the file can't be read. */
export function webpSize(src: string): { width: number; height: number } {
  try {
    const b = readFileSync(path.join(process.cwd(), "public", src));
    const chunk = b.toString("ascii", 12, 16);
    if (chunk === "VP8X") return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
    if (chunk === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    if (chunk === "VP8L") {
      const v = b.readUInt32LE(21);
      return { width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 };
    }
  } catch {
    /* fall through */
  }
  return { width: 1600, height: 950 };
}
