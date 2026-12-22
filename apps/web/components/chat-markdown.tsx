"use client";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Safe markdown for chat posts, the channel summary and ask cards (owner, #613): headings (as bold lines),
 * `-`/`*`/`1.` lists, **bold**, *italic*, `code`, ``` blocks, [links](https://…). React elements only — no
 * raw HTML is ever injected. Same idea as the blog's markdown-lite (app/blog/[slug]/page.tsx), but line by
 * line: agent posts mix list lines and text without blank lines between them.
 */
const SAFE_HREF = /^(https?:\/\/|mailto:)/i;

export function inlineMd(text: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|_[^_\s][^_]*_|\[[^\]]+\]\([^)\s]+\))/g).map((t, i) => {
    if (t.length > 1 && t.startsWith("`") && t.endsWith("`")) return <code key={i} className="rounded bg-white/[0.06] px-1 py-px font-mono text-[0.9em]">{t.slice(1, -1)}</code>;
    if (t.length > 3 && t.startsWith("**") && t.endsWith("**")) return <strong key={i} className="font-semibold">{t.slice(2, -2)}</strong>;
    if (t.length > 2 && ((t.startsWith("*") && t.endsWith("*")) || (t.startsWith("_") && t.endsWith("_")))) return <em key={i}>{t.slice(1, -1)}</em>;
    const link = t.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
    if (link) {
      const [, label, href] = link;
      return SAFE_HREF.test(href!) ? (
        <a key={i} href={href} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-2">
          {label}
        </a>
      ) : (
        label
      );
    }
    return t;
  });
}

type Block = { kind: "p" | "h" | "ul" | "ol" | "pre"; lines: string[] };

export function mdBlocks(src: string): Block[] {
  const out: Block[] = [];
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.trimStart().startsWith("```")) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trimStart().startsWith("```"); i++) body.push(lines[i]!);
      out.push({ kind: "pre", lines: body });
      continue;
    }
    const last = out[out.length - 1];
    const h = l.match(/^\s{0,3}#{1,6}\s+(.*)$/);
    const ul = l.match(/^\s*[-*•]\s+(.*)$/);
    const ol = l.match(/^\s*\d+[.)]\s+(.*)$/);
    if (!l.trim()) out.push({ kind: "p", lines: [] });
    else if (h) out.push({ kind: "h", lines: [h[1]!] });
    else if (ul) last?.kind === "ul" ? last.lines.push(ul[1]!) : out.push({ kind: "ul", lines: [ul[1]!] });
    else if (ol) last?.kind === "ol" ? last.lines.push(ol[1]!) : out.push({ kind: "ol", lines: [ol[1]!] });
    else last?.kind === "p" && last.lines.length ? last.lines.push(l) : out.push({ kind: "p", lines: [l] });
  }
  return out.filter((b) => b.lines.length || b.kind === "pre");
}

export function ChatMarkdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn("ph-no-capture flex min-w-0 flex-col gap-2 break-words", className)}>
      {mdBlocks(text).map((b, i) =>
        b.kind === "pre" ? (
          <pre key={i} className="overflow-x-auto rounded-md bg-white/[0.04] px-3 py-2 font-mono text-[12.5px] leading-5">
            <code>{b.lines.join("\n")}</code>
          </pre>
        ) : b.kind === "h" ? (
          <p key={i} className="font-semibold">{inlineMd(b.lines[0]!)}</p>
        ) : b.kind === "ul" ? (
          <ul key={i} className="flex list-disc flex-col gap-1 pl-5">
            {b.lines.map((l, j) => <li key={j}>{inlineMd(l)}</li>)}
          </ul>
        ) : b.kind === "ol" ? (
          <ol key={i} className="flex list-decimal flex-col gap-1 pl-5">
            {b.lines.map((l, j) => <li key={j}>{inlineMd(l)}</li>)}
          </ol>
        ) : (
          <p key={i}>
            {b.lines.map((l, j) => (
              <span key={j}>
                {j > 0 && <br />}
                {inlineMd(l)}
              </span>
            ))}
          </p>
        ),
      )}
    </div>
  );
}

/** Long content folds to `lines` lines with a fade and "Show more" / "Show less" (owner, #613). */
export function Collapsible({ children, lines = 6, className }: { children: ReactNode; lines?: number; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const maxH = `${lines * 1.625}em`; // leading-relaxed
  useLayoutEffect(() => {
    const el = box.current;
    if (el) setLong(el.scrollHeight > el.clientHeight + 4 || open);
  }, [children, open]);
  return (
    <div className={className}>
      <div ref={box} className={cn("relative overflow-hidden", !open && long && "chat-fade")} style={open ? undefined : { maxHeight: maxH }}>
        {children}
      </div>
      {long && (
        <button type="button" className="mt-1 text-[12.5px] font-medium text-primary hover:underline" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}
