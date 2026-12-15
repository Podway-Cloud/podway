import { describe, it, expect } from "vitest";
import { bundlesBetween } from "@/lib/bundle-update";
import type { BundleRow } from "@/lib/bundle-manifest";

// The real ladder on 2026-11-04: a pod on image 0.8.78 saw only 0.8.85's line in "What changes".
const b = (version: string, status: string): BundleRow => ({ id: `id-${version}`, version, status }) as unknown as BundleRow;
const all = [
  b("0.8.79", "retired"),
  b("0.8.80", "retired"),
  b("0.8.81", "superseded"),
  b("0.8.82", "candidate"),
  b("0.8.83", "candidate"),
  b("0.8.84", "superseded"),
  b("0.8.85", "current"),
];

describe("bundlesBetween — what a Quick update catches a pod up on", () => {
  it("lists every shipped bundle newer than the pod, newest first; no test-only or retired ones", () => {
    expect(bundlesBetween(all, "0.8.78", all[6]!).map((x) => x.version)).toEqual(["0.8.85", "0.8.84", "0.8.81"]);
  });
  it("starts after the bundle the pod already runs", () => {
    expect(bundlesBetween(all, "0.8.84", all[6]!).map((x) => x.version)).toEqual(["0.8.85"]);
  });
});
