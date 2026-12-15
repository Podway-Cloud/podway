"use client";

import { useEffect } from "react";
import { useTheme } from "next-themes";

/** Fumadocs styles dark mode off a `.dark` class (code highlighting, dark: variants). The site theme lives
 * in data-theme (light / dark / podway), so mirror it while the docs are mounted. */
export default function DocsDarkClass() {
  const { resolvedTheme } = useTheme();
  useEffect(() => {
    const html = document.documentElement;
    html.classList.toggle("dark", resolvedTheme !== "light");
    return () => html.classList.remove("dark");
  }, [resolvedTheme]);
  return null;
}
