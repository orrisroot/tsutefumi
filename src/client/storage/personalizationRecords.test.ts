import { describe, expect, it } from "vitest";
import { DEFAULT_PROFILE_ID } from "../../shared/constants.ts";
import { isProfileReadOnly, readOnlyProfileIds } from "./personalizationRecords";

describe("isProfileReadOnly", () => {
  it("follows the profile's flag, except for the default profile", () => {
    expect(isProfileReadOnly({ id: "team", read_only: true })).toBe(true);
    expect(isProfileReadOnly({ id: "team", read_only: false })).toBe(false);
    expect(isProfileReadOnly({ id: DEFAULT_PROFILE_ID, read_only: true })).toBe(false);
    expect(isProfileReadOnly(undefined)).toBe(false);
  });
});

describe("readOnlyProfileIds", () => {
  it("collects the ids of the profiles that refuse edits", () => {
    expect(
      readOnlyProfileIds([
        { id: DEFAULT_PROFILE_ID, read_only: true },
        { id: "team", read_only: true },
        { id: "mine", read_only: false },
      ]),
    ).toEqual(new Set(["team"]));
  });
});
