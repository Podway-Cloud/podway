import { NextResponse } from "next/server";
/** The browser says this navigation loads into a frame (Fetch Metadata; all current browsers send it). */
export function isFramed(h: Headers): boolean {
  const dest = h.get("sec-fetch-dest");
  return dest === "iframe" || dest === "frame";
}

/** Whether a better-auth session cookie came with the request — by name only. */
export function hasSessionCookie(h: Headers): boolean {
  return /(^|;\s*)(__Secure-)?better-auth\.session_token=/.test(h.get("cookie") ?? "");
}

export function browserFamily(ua: string | null): string {
  if (!ua) return "unknown";
  if (/Edg\//.test(ua)) return "edge";
  if (/Firefox\//.test(ua)) return "firefox";
  if (/Chrome\//.test(ua)) return "chrome";
  if (/Safari\//.test(ua)) return "safari";
  return "other";
}

/** A tiny page for the preview frame: open the same sign-in hop top-level, where the session cookie works. */
export function breakOutPage(href: string): NextResponse {
  const safe = href.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Open preview</title>
<style>:root{color-scheme:light dark;--bg:#f6f7f9;--fg:#1b2230;--muted:#5b6475;--accent:#2563eb}
@media (prefers-color-scheme:dark){:root{--bg:#0f141c;--fg:#e6e9ef;--muted:#9aa3b2;--accent:#3b82f6}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif;padding:16px;box-sizing:border-box}
main{max-width:28rem;text-align:center}p{color:var(--muted);margin:.5rem 0 1.25rem}
a{display:inline-block;background:var(--accent);color:#fff;text-decoration:none;padding:.6rem 1rem;border-radius:.5rem;font-weight:600}
a:focus-visible{outline:2px solid var(--fg);outline-offset:2px}</style></head>
<body><main><h1 style="font-size:1.1rem;margin:0">This preview is private</h1>
<p>It can't confirm your sign-in inside this frame. Open it in a new tab to view it.</p>
<a href="${safe}" target="_blank" rel="noopener" data-testid="preview-open-new-tab">Open preview in a new tab</a></main></body></html>`;
  return new NextResponse(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
