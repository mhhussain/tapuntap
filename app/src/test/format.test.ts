import { describe, it, expect } from "vitest";
import { colorTone, fmtTime } from "../lib/format";

describe("colorTone", () => {
  it("handles colorless, mono, multi", () => {
    expect(colorTone([])).toContain("oklch");
    expect(colorTone(["U"])).toContain("oklch");
    expect(colorTone(["U", "R"])).toContain("oklch");
  });
});

describe("fmtTime", () => {
  it("returns empty for falsy", () => {
    expect(fmtTime(null)).toBe("");
    expect(fmtTime(0)).toBe("");
  });
});

import { toMillis } from "../lib/format";
describe("toMillis", () => {
  it("handles Firestore Timestamps, plain {seconds} objects, numbers and ISO strings", () => {
    expect(toMillis({ toMillis: () => 1234 })).toBe(1234);
    expect(toMillis({ seconds: 2, nanoseconds: 5_000_000 })).toBe(2005);
    expect(toMillis(99)).toBe(99);
    expect(toMillis("1970-01-01T00:00:01.000Z")).toBe(1000);
    expect(toMillis(null)).toBeNull();
    expect(toMillis({})).toBeNull();
  });
  it("fmtTime no longer renders 'Invalid Date' for a Timestamp", () => {
    expect(fmtTime({ toMillis: () => 86_400_000 })).not.toMatch(/Invalid/);
  });
});
