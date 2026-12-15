import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import { BLOG_BYLINE, getPost } from "@/lib/blog";

/** One branded link-preview card per post (1200×630): the post title, the Podway mark and the site tokens
 * (--background #0b1220, --lp-muted #93a1b8, --accent-light #7aaaf9, --lp-accent #2f6bff) in Inter. */
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// process.cwd() is apps/web in dev, build and the standalone server (server.js chdirs to its own dir).
const file = (p: string) => readFile(path.join(process.cwd(), p));

export async function blogCard(slug: string) {
  const post = getPost(slug);
  const [mark, w400, w600, w700] = await Promise.all([
    file("public/podway-mark.svg"),
    file("app/blog/[slug]/og/inter-400.woff"),
    file("app/blog/[slug]/og/inter-600.woff"),
    file("app/blog/[slug]/og/inter-700.woff"),
  ]);
  const title = post?.title ?? "Podway blog";
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          background: "radial-gradient(ellipse at 20% 0%, #16264a 0%, #0b1220 65%)",
          fontFamily: "Inter",
          color: "#eef2f8",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`data:image/svg+xml;base64,${mark.toString("base64")}`} width={74} height={63} alt="" />
          <div style={{ display: "flex", fontSize: 44, fontWeight: 700, letterSpacing: -1 }}>
            <span style={{ color: "#7aaaf9" }}>pod</span>
            <span style={{ color: "#2f6bff" }}>way</span>
          </div>
        </div>
        <div style={{ display: "flex", fontSize: title.length > 70 ? 54 : 62, fontWeight: 600, lineHeight: 1.15, letterSpacing: -1.2 }}>
          {title}
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 26, color: "#93a1b8" }}>
          <span>
            By {BLOG_BYLINE.name}, {BLOG_BYLINE.role}
          </span>
          <span style={{ color: "#7aaaf9" }}>podway.io/blog</span>
        </div>
      </div>
    ),
    {
      ...size,
      fonts: [
        { name: "Inter", data: w400, weight: 400, style: "normal" },
        { name: "Inter", data: w600, weight: 600, style: "normal" },
        { name: "Inter", data: w700, weight: 700, style: "normal" },
      ],
    },
  );
}
