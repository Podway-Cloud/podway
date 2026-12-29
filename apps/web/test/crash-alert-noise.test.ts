import { describe, it, expect, vi, beforeEach } from "vitest";

const notifyOps = vi.fn(async () => undefined);
vi.mock("server-only", () => ({}));
vi.mock("@podway/auth", () => ({ notifyOps: (...a: unknown[]) => notifyOps(...(a as [])) }));
vi.mock("@podway/control-plane", () => ({ AgentMessages: class {}, SYSTEM_SENDER: "podway" }));
vi.mock("@podway/db", () => ({ createAppDb: () => ({}), pods: {}, eq: () => ({}) }));

const { reportCrash } = await import("@/lib/crash-alert");

// 2026-10-19: a bot scan sent ~10 random server-action IDs in 25 s and each one paged the owner as a crash.
describe("crash alerts skip what is not a crash", () => {
  beforeEach(() => notifyOps.mockClear());

  it("does not alert on 'Failed to find Server Action' (a scan or a stale tab)", async () => {
    await reportCrash({ message: "Failed to find Server Action. This request might be from an older or newer deployment.", path: "/index.php", digest: "9c152911479c9d4b" });
    expect(notifyOps).not.toHaveBeenCalled();
  });

  it("does not alert on an old tab's router-state header (version skew, 2026-11-07)", async () => {
    await reportCrash({ message: "The router state header was sent but could not be parsed.", path: "/dashboard?_rsc=BfFxyg2BjQMIo6nH", digest: "1d36aff4820541d1" });
    expect(notifyOps).not.toHaveBeenCalled();
  });

  it("does not alert on scanner paths (2026-11-07: a FormData parse error on /HM/M_Main/AjaxUpload.aspx)", async () => {
    await reportCrash({ message: "Failed to parse body as FormData.", path: "/HM/M_Main/AjaxUpload.aspx", digest: "aec72b56a40960d0" });
    await reportCrash({ message: "Error: boom", path: "/wp-admin/setup.php", digest: "x1" });
    await reportCrash({ message: "Error: boom", path: "/.env", digest: "x2" });
    // 2026-11-11: bots POST multipart to random /RSC/<id>.txt paths (not a podway route).
    await reportCrash({ message: "Failed to parse body as FormData.", path: "/RSC/s0l9ect437htmqp.txt", digest: "5db72481f74374b1" });
    // 2026-12-29: a scan POSTed large bodies to phpinfo paths and each one paged as a crash.
    for (const path of ["/index.php/phpinfo", "/frontend_dev.php/$", "/php-info", "/phpinfo", "/_profiler/phpinfo"])
      await reportCrash({ message: "Body exceeded 1 MB limit.", path, digest: path });
    expect(notifyOps).not.toHaveBeenCalled();
  });

  // 2026-12-20: a cockpit tab left open after its pod was deleted kept polling owner-scoped server actions
  // (listCustomDomains, getPodReports); each threw ControlError not_found and paged twice as a crash.
  it("does not alert when a pod action targets a pod that no longer exists", async () => {
    await reportCrash({ message: "pod lonely-marlin-6ad0 not found", path: "/dashboard/pods/lonely-marlin-6ad0?tab=settings", digest: "460117155" });
    expect(notifyOps).not.toHaveBeenCalled();
  });

  it("still alerts on a store-level 'pod record … not found' (a broken write, not a stale tab)", async () => {
    await reportCrash({ message: "pod record lonely-marlin-6ad0 not found", path: "/dashboard/pods/x", digest: "rec1" });
    expect(notifyOps).toHaveBeenCalledTimes(1);
  });

  it("still alerts on a FormData parse error on one of our own routes", async () => {
    await reportCrash({ message: "Failed to parse body as FormData.", path: "/dashboard/settings", digest: "ours1" });
    expect(notifyOps).toHaveBeenCalledTimes(1);
  });

  it("still alerts on a real crash", async () => {
    await reportCrash({ message: "TypeError: cannot read properties of undefined", path: "/dashboard", digest: "abc123def456" });
    expect(notifyOps).toHaveBeenCalledTimes(1);
  });
});
