import Link from "next/link";
import type { ReactNode } from "react";

/**
 * One row = one destination: a tap anywhere opens the row. The FIRST cell holds the row's one real link
 * (focusable, announced). Every other cell keeps its content as plain text — so a screen reader still
 * reads the values — with an empty aria-hidden, tabIndex -1 link laid over THAT cell as the tap target.
 * (Until 2026-11-04 the other cells' whole content sat inside aria-hidden links, which hid every value
 * but the first from assistive tech.) The overlay is per CELL, never stretched over the <tr>: a table row
 * is not a reliable containing block, and a row overlay once covered the whole table and ate touch
 * scrolling (2026-07-29).
 */
export function RowCell({ href, first, className = "", children }: { href: string; first?: boolean; className?: string; children: ReactNode }) {
  if (first)
    return (
      <Link href={href} className={`-mx-3 -my-2.5 block px-3 py-2.5 focus-visible:outline-none ${className}`}>
        {children}
      </Link>
    );
  return (
    <div className={`relative ${className}`}>
      {children}
      <Link href={href} tabIndex={-1} aria-hidden="true" className="absolute -inset-x-3 -inset-y-2.5" />
    </div>
  );
}

/** Row classes: hover tint, pressed tint, and a visible focus ring for the row while its link has focus. */
export const ROW =
  "border-t border-border/60 hover:bg-white/[0.06] has-[a:active]:bg-primary/10 has-[a:focus-visible]:outline has-[a:focus-visible]:outline-2 has-[a:focus-visible]:-outline-offset-2 has-[a:focus-visible]:outline-ring";

/** A phone card that is ONE link (the whole card), with a chevron. */
export function RowCard({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="flex items-center gap-3 border-t border-border/60 px-1 py-3 first:border-t-0 hover:bg-white/[0.06] active:bg-primary/10 focus-visible:outline-2 focus-visible:outline-ring"
    >
      <div className="min-w-0 flex-1">{children}</div>
      <span aria-hidden="true" className="text-muted-foreground">›</span>
    </Link>
  );
}
