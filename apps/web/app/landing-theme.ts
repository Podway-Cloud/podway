/** localStorage key for the agent-computer landing's theme ("dark" | "light"); white is the default
 * (owner, 2026-11-10). */
export const LANDING_THEME_KEY = "podway-landing-theme";

/** Runs inline at the top of the landing root, before its content paints, so a dark-chooser never sees a
 * white flash. Self-contained: it is serialized into the HTML. */
export const LANDING_THEME_SCRIPT = `try{if(localStorage.getItem(${JSON.stringify(LANDING_THEME_KEY)})==="dark")document.currentScript.parentElement.setAttribute("data-theme","dark")}catch(e){}`;
