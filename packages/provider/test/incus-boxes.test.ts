import { describe, expect, it } from "vitest";
import { isIncusProvider } from "@podway/shared";
import { loadIncusBoxes, loadIncusClientOptions, loadIncusConfig, parseNewPodBoxes } from "../src/index.js";

const base = {
  PODWAY_INCUS_URL: "https://10.200.0.1:8443",
  PODWAY_INCUS_CLIENT_CERT: "CERT",
  PODWAY_INCUS_CLIENT_KEY: "KEY",
  PODWAY_INCUS_IMAGE_DIGEST: "abc",
  PODWAY_BOX_RAM_GB: "250",
};

describe("loadIncusBoxes (multi-box-us)", () => {
  it("no PODWAY_INCUS_URL ⇒ no boxes", () => {
    expect(loadIncusBoxes({})).toEqual([]);
  });

  it("one box: exactly the old single-provider wiring", () => {
    expect(loadIncusBoxes(base)).toEqual([
      { name: "incus", client: loadIncusClientOptions(base), config: loadIncusConfig(base), ramGb: 250 },
    ]);
  });

  it("a second box gets its own URL, region and ceiling, sharing cert and image", () => {
    const env = { ...base, PODWAY_INCUS_BOXES: "phx", PODWAY_INCUS_PHX_URL: "https://10.201.0.1:8443", PODWAY_INCUS_PHX_REGION: "gthost-phx", PODWAY_INCUS_PHX_RAM_GB: "60" };
    const [, phx] = loadIncusBoxes(env);
    expect(phx).toMatchObject({ name: "incus-phx", ramGb: 60, client: { baseUrl: "https://10.201.0.1:8443", clientCertPem: "CERT" }, config: { region: "gthost-phx", imageDigest: "abc" } });
    expect(phx!.config.bundleBaseUrl).toBeUndefined(); // no own bundle server ⇒ box 1's
    expect(loadIncusBoxes({ ...env, PODWAY_INCUS_PHX_BUNDLE_URL: "http://10.201.0.1:8444" })[1]!.config.bundleBaseUrl).toBe("http://10.201.0.1:8444");
  });

  it("refuses a listed box without a URL or with a bad id", () => {
    expect(() => loadIncusBoxes({ ...base, PODWAY_INCUS_BOXES: "phx" })).toThrow(/PODWAY_INCUS_PHX_URL/);
    expect(() => loadIncusBoxes({ ...base, PODWAY_INCUS_BOXES: "p-x" })).toThrow(/bad box id/);
  });

  it("isIncusProvider knows every box's provider name", () => {
    expect(["incus", "incus-phx", "local", null, "incusx"].map(isIncusProvider)).toEqual([true, true, false, false, false]);
  });

  it("PODWAY_NEW_POD_BOXES takes box ids or provider names (owner's go-live: phx,incus) and drops an unknown box loudly", () => {
    const boxes = [{ name: "incus" }, { name: "incus-phx" }];
    expect(parseNewPodBoxes({ PODWAY_NEW_POD_BOXES: "phx, incus" }, boxes)).toEqual(["incus-phx", "incus"]);
    expect(parseNewPodBoxes({ PODWAY_NEW_POD_BOXES: "incus-phx" }, boxes)).toEqual(["incus-phx"]);
    expect(parseNewPodBoxes({}, boxes)).toBeUndefined();
    const warned: string[] = [];
    expect(parseNewPodBoxes({ PODWAY_NEW_POD_BOXES: "lax,incus" }, boxes, (m) => warned.push(m))).toEqual(["incus"]);
    expect(warned).toEqual(['PODWAY_NEW_POD_BOXES: no box "lax" — ignored']);
  });
});
