import { describe, expect, it } from "vitest";
import { visibleSettingsCategories } from "@/lib/settings-categories";

const ids = (oss: boolean, passkeys: boolean) => visibleSettingsCategories({ oss, passkeys }).map((c) => c.id);

describe("settings categories per edition", () => {
  it("cloud shows every category", () => {
    expect(ids(false, true)).toEqual(["notifications", "updates", "connections", "signin", "appearance"]);
  });
  it("self-host drops the categories whose cards are cloud-only (Updates, Connections)", () => {
    expect(ids(true, true)).toEqual(["notifications", "signin", "appearance"]);
  });
  it("Sign-in shows only where passkeys are enabled", () => {
    expect(ids(true, false)).toEqual(["notifications", "appearance"]);
  });
});
