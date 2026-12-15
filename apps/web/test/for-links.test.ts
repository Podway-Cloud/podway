import { describe, it, expect } from "vitest";
import { parseForPath, resolveForLink } from "../lib/for-links";

const q = (path: string) => new URL(path, "https://x.test").searchParams;

describe("for-links", () => {
  it("cc (Claude Code cold email) lands on the video page with ref and utm", () => {
    const p = resolveForLink(["cc", "acme"])!;
    expect(new URL(p, "https://x.test").pathname).toBe("/agent-computer");
    const s = q(p);
    expect([s.get("ref"), s.get("utm_source"), s.get("utm_medium"), s.get("utm_campaign")]).toEqual(["for-cc-acme", "email", "outreach", "cc"]);
  });
  it("campaign + slug → campaign destination with ref and utm", () => {
    const p = resolveForLink(["smb", "daria"])!;
    expect(p.startsWith("/start?")).toBe(true);
    const s = q(p);
    expect(s.get("app")).toBe("byo-project");
    expect(s.get("ref")).toBe("for-smb-daria");
    expect(s.get("utm_source")).toBe("email");
    expect(s.get("utm_medium")).toBe("outreach");
    expect(s.get("utm_campaign")).toBe("smb");
    expect(s.get("utm_content")).toBe("daria");
  });

  it("slug only → generic /start, campaign 'link'", () => {
    const s = q(resolveForLink(["ramkedem"])!);
    expect(s.get("ref")).toBe("for-ramkedem");
    expect(s.get("utm_campaign")).toBe("link");
    expect(s.get("utm_source")).toBe("link");
  });

  it("unknown campaign still lands on /start", () => {
    const p = resolveForLink(["nope", "x"])!;
    expect(p.startsWith("/start?")).toBe(true);
    expect(q(p).get("ref")).toBe("for-nope-x");
  });

  it("pinned destination from for-links.json keeps the attribution query", () => {
    const p = resolveForLink(["blog", "sleep"])!;
    expect(p.startsWith("/blog/claude-code-scheduled-tasks-overnight?")).toBe(true);
    expect(q(p).get("ref")).toBe("for-blog-sleep");
  });

  it("case-folds, and rejects junk, empty and too-deep paths", () => {
    expect(parseForPath(["SMB", "Daria"])).toEqual({ campaign: "smb", slug: "daria" });
    expect(resolveForLink([])).toBeNull();
    expect(resolveForLink(["a", "b", "c"])).toBeNull();
    expect(resolveForLink(["smb", "da ria"])).toBeNull();
    expect(resolveForLink(["smb", "../etc"])).toBeNull();
    expect(resolveForLink(["smb", "<script>"])).toBeNull();
    expect(resolveForLink(["-leading"])).toBeNull();
  });

  it("never produces a ref that sanitizeRef would cut (REF_MAX_LEN)", () => {
    const longest = "a".repeat(48);
    expect(q(resolveForLink([longest, longest])!).get("ref")).toBe(`for-${longest}-${longest}`);
    expect(resolveForLink(["smb", "a".repeat(49)])).toBeNull();
  });
});
