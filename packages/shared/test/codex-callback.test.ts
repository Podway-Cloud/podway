import { describe, it, expect } from "vitest";
import { parseCodexCallback, codexCallbackUrl } from "../src/codex-callback.js";

const ok = { code: "ac_ABC-123.x_y~z", state: "St4te_-." };

describe("parseCodexCallback — only the pod's own Codex callback address", () => {
  it("accepts the address of the page that did not load (127.0.0.1 or localhost) and a bare query", () => {
    for (const t of [
      "http://127.0.0.1:1455/auth/callback?code=ac_ABC-123.x_y~z&state=St4te_-.",
      "http://localhost:1455/auth/callback?state=St4te_-.&code=ac_ABC-123.x_y~z",
      "  http://127.0.0.1:1455/auth/callback?code=ac_ABC-123.x_y~z&state=St4te_-.\n",
      "?code=ac_ABC-123.x_y~z&state=St4te_-.",
      "code=ac_ABC-123.x_y~z&state=St4te_-.",
    ])
      expect(parseCodexCallback(t), t).toEqual(ok);
  });

  it("accepts the real ChatGPT return (it adds scope=…) and forwards ONLY code + state", () => {
    const real =
      "http://127.0.0.1:1455/auth/callback?code=ac.2.AAC-x_Y&scope=openid+profile+email+offline_access+api.connectors.read&state=pcT_eV6-k";
    const c = parseCodexCallback(real);
    expect(c).toEqual({ code: "ac.2.AAC-x_Y", state: "pcT_eV6-k" });
    expect(codexCallbackUrl(c!)).toBe("http://127.0.0.1:1455/auth/callback?code=ac.2.AAC-x_Y&state=pcT_eV6-k");
    expect(parseCodexCallback("http://127.0.0.1:1455/auth/callback?code=a&state=b&next=http://evil")).toEqual({ code: "a", state: "b" });
  });

  it("rejects other hosts, ports, paths, schemes, missing or doubled params and odd characters", () => {
    for (const t of [
      "",
      "https://127.0.0.1:1455/auth/callback?code=a&state=b",
      "http://127.0.0.2:1455/auth/callback?code=a&state=b",
      "http://evil.example:1455/auth/callback?code=a&state=b",
      "http://127.0.0.1.evil.example:1455/auth/callback?code=a&state=b",
      "http://127.0.0.1:1456/auth/callback?code=a&state=b",
      "http://127.0.0.1/auth/callback?code=a&state=b",
      "http://127.0.0.1:1455/auth/callbackx?code=a&state=b",
      "http://127.0.0.1:1455/cancel?code=a&state=b",
      "http://user:pw@127.0.0.1:1455/auth/callback?code=a&state=b",
      "http://127.0.0.1:1455/auth/callback?code=a&state=b#x",
      "http://127.0.0.1:1455/auth/callback?code=a",
      "http://127.0.0.1:1455/auth/callback?code=a&code=b&state=c",
      "http://127.0.0.1:1455/auth/callback?code=a%20b&state=c",
      "http://127.0.0.1:1455/auth/callback?code=a'&state=c",
      "javascript:alert(1)//127.0.0.1:1455/auth/callback?code=a&state=b",
      "state=b",
      "ABCD-1234",
      "https://chatgpt.com/",
    ])
      expect(parseCodexCallback(t), t).toBeNull();
  });

  it("calls only 127.0.0.1:1455/auth/callback", () => {
    expect(codexCallbackUrl(ok)).toBe("http://127.0.0.1:1455/auth/callback?code=ac_ABC-123.x_y~z&state=St4te_-.");
  });
});
