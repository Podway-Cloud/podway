import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { webpSize } from "@/lib/webp-size";
import styles from "./blog.module.css";

/** Inline markdown-lite: `code`, **bold** (which may hold `code` and links), *italic*, [text](url). Everything else is plain text (React escapes it). */
export function Inline({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|\[[^\]]+\]\([^)\s]+\))/g);
  return (
    <>
      {parts.map((t, i) => {
        if (t.startsWith("`") && t.endsWith("`") && t.length > 1) return <code key={i}>{t.slice(1, -1)}</code>;
        if (t.startsWith("**") && t.endsWith("**") && t.length > 3) return <strong key={i}><Inline text={t.slice(2, -2)} /></strong>;
        if (/^\*[^*\s][^*]*\*$/.test(t)) return <em key={i}><Inline text={t.slice(1, -1)} /></em>;
        const link = t.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
        if (link) {
          const [, label, href] = link;
          return href!.startsWith("/") ? (
            <Link key={i} href={href!}>{label}</Link>
          ) : (
            <a key={i} href={href} rel="noopener">{label}</a>
          );
        }
        return t;
      })}
    </>
  );
}

/** Markdown-lite → plain text: drop **, *, ` and keep link labels. */
export const plainText = (s: string) => s.replace(/\*\*|`|\\/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/(^|[^\w*])\*([^*\s][^*]*)\*/g, "$1$2");

/** The anchor id of a `## ` heading: "Turn it on" → "turn-it-on". */
export const headingId = (heading: string) => plainText(heading).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** The post's `## ` headings, in order (the "On this page" rail). */
export const bodyHeadings = (body: string) => [...body.replace(/```[\s\S]*?```/g, "").matchAll(/^## (.+)$/gm)].map(([, h]) => ({ id: headingId(h!), text: plainText(h!) }));

/** Split a `| a | b |` table row into trimmed cells. */
export function tableCells(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
}

/** A fence nested under a list item is indented; strip the shared indent so the code starts at column 0. */
function dedent(code: string): string {
  const lines = code.split("\n");
  const n = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^ */)![0].length));
  return n > 0 && Number.isFinite(n) ? lines.map((l) => l.slice(n)).join("\n") : code;
}

/** Render the markdown-lite body: blank-line paragraphs, `## ` headings, `- ` and `1. ` lists,
 * `| a | b |` tables (header row, then a `|---|` separator), ``` code blocks, and inline
 * `code` / **bold** / *italic* / [links](url). */
/** `insert` renders before the `## ` heading whose text is `before`; without one (or when it matches no heading),
 * right after the first block: the answer paragraph. The post page puts its top next step there. */
export function BlogBody({ body, insert }: { body: string; insert?: { before?: string; node: ReactNode } }) {
  // Code fences first (their content may hold blank lines), then the rest by blank lines.
  const blocks = body
    .trim()
    .split(/(```[\s\S]*?```)/)
    .flatMap((chunk) => (chunk.startsWith("```") ? [chunk] : chunk.trim() ? chunk.trim().split(/\n\n+/) : []));
  const byHeading = insert?.before ? blocks.findIndex((b) => b.startsWith("## ") && headingId(b.slice(3)) === headingId(insert.before!)) : -1;
  const at = !insert || blocks.length < 2 ? -1 : byHeading > 0 ? byHeading : 1;
  return (
    <article className={styles.prose}>
      {blocks.map((block, i) => (i === at ? <Fragment key={i}>{insert!.node}{renderBlock(block, i)}</Fragment> : renderBlock(block, i)))}
    </article>
  );
}

/** One block of the body: a code fence, heading, figure, table, list or paragraph. */
function renderBlock(block: string, i: number) {
  if (block.startsWith("```")) {
    return (
      <pre key={i}>
        <code>{dedent(block.replace(/^```[^\n]*\n?/, "").replace(/\n?[ \t]*```$/, ""))}</code>
      </pre>
    );
  }
  if (block.startsWith("## ")) return <h2 key={i} id={headingId(block.slice(3))}><Inline text={block.slice(3)} /></h2>;
  // ![alt](/src.webp "caption"): one screenshot with a caption, 1600 wide; its height is read from the file.
  const img = block.match(/^!\[([^\]]+)\]\((\S+) "([^"]+)"\)$/);
  if (img) {
    const { width, height } = webpSize(img[2]!);
    return (
      <figure key={i}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={img[2]} alt={img[1]} width={width} height={height} loading="lazy" />
        <figcaption>{img[3]}</figcaption>
      </figure>
    );
  }
  const lines = block.split("\n");
  if (lines.length >= 3 && lines.every((l) => l.startsWith("|")) && /^\|[\s:|-]+\|$/.test(lines[1]!.trim())) {
    const [head, , ...rows] = lines;
    return (
      <div key={i} className={styles.table}>
        <table>
          <thead>
            <tr>
              {tableCells(head!).map((c, j) => (
                <th key={j} scope="col"><Inline text={c} /></th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, j) => (
              <tr key={j}>
                {tableCells(r).map((c, k) =>
                  k === 0 ? (
                    <th key={k} scope="row"><Inline text={c} /></th>
                  ) : (
                    <td key={k}><Inline text={c} /></td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (lines.every((l) => l.startsWith("- "))) {
    return (
      <ul key={i}>
        {lines.map((l, j) => (
          <li key={j}><Inline text={l.slice(2)} /></li>
        ))}
      </ul>
    );
  }
  if (lines.every((l) => /^\d+\. /.test(l))) {
    return (
      <ol key={i} start={Number(lines[0]!.match(/^\d+/)![0])}>
        {lines.map((l, j) => (
          <li key={j}><Inline text={l.replace(/^\d+\. /, "")} /></li>
        ))}
      </ol>
    );
  }
  return <p key={i}><Inline text={block} /></p>;
}
