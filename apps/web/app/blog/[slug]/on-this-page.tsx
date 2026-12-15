"use client";

import { useEffect, useState } from "react";
import styles from "@/components/blog.module.css";

/** "On this page": a link per h2, the one being read marked aria-current. Server-rendered, so the client only
 * moves the highlight (no layout shift). */
export default function OnThisPage({ headings }: { headings: { id: string; text: string }[] }) {
  const [active, setActive] = useState(headings[0]?.id);
  useEffect(() => {
    const els = headings.map((h) => document.getElementById(h.id)).filter((e): e is HTMLElement => !!e);
    // The section being read: the last heading above the top third of the viewport.
    const pick = () => {
      const line = window.innerHeight / 3;
      setActive((els.filter((e) => e.getBoundingClientRect().top <= line).pop() ?? els[0])?.id);
    };
    const io = new IntersectionObserver(pick, { rootMargin: "0px 0px -66% 0px" });
    els.forEach((e) => io.observe(e));
    pick();
    return () => io.disconnect();
  }, [headings]);
  return (
    <nav aria-label="On this page">
      <span className={styles.label}>On this page</span>
      <ol>
        {headings.map((h) => (
          <li key={h.id}>
            <a href={`#${h.id}`} aria-current={h.id === active ? "true" : undefined}>{h.text}</a>
          </li>
        ))}
      </ol>
    </nav>
  );
}
