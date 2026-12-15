import { describe, expect, it } from "vitest";
import { isStoredAdminLevel, STORED_ADMIN_LEVELS } from "@/lib/domains/food-security/backfill";

describe("food-security stored admin levels", () => {
  it("stores national (0) and state (1) only", () => {
    expect(isStoredAdminLevel(0)).toBe(true);
    expect(isStoredAdminLevel(1)).toBe(true);
  });

  it("excludes LGA (2) and anything else", () => {
    expect(isStoredAdminLevel(2)).toBe(false);
    expect(isStoredAdminLevel(3)).toBe(false);
    expect(isStoredAdminLevel(-1)).toBe(false);
  });

  it("STORED_ADMIN_LEVELS is exactly [0, 1]", () => {
    expect([...STORED_ADMIN_LEVELS]).toEqual([0, 1]);
  });
});
