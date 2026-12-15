"use client";

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";
import styles from "./landing-agent.module.css";
import { LANDING_THEME_KEY } from "./landing-theme";

export default function LandingThemeToggle() {
  const [dark, setDark] = useState(false);
  // The inline script may already have set dark before hydration: read the real state from the root.
  useEffect(() => {
    setDark(document.querySelector("[data-landing-root]")?.getAttribute("data-theme") === "dark");
  }, []);
  const toggle = () => {
    const next = !dark;
    const root = document.querySelector("[data-landing-root]");
    if (next) root?.setAttribute("data-theme", "dark");
    else root?.removeAttribute("data-theme");
    setDark(next);
    try {
      localStorage.setItem(LANDING_THEME_KEY, next ? "dark" : "light");
    } catch {
      // private mode / blocked storage: the choice just lasts for this page view
    }
  };
  return (
    <button type="button" className={styles.themeToggle} aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
      aria-pressed={dark} onClick={toggle}>
      {dark ? <Sun aria-hidden /> : <Moon aria-hidden />}
    </button>
  );
}
