import { describe, expect, it } from "vitest";
import { dueAutomatic } from "./task-briefs";

describe("when the task briefs run", () => {
  it("once each evening after the wind-down, and the next morning only if the evening was missed", () => {
    expect(dueAutomatic("evening", "2026-12-07", undefined)).toBe(true);
    expect(dueAutomatic("evening", "2026-12-07", "2026-12-07")).toBe(false);
    expect(dueAutomatic("evening", "2026-12-07", "2026-12-06")).toBe(true);
    // morning: last night ran (the day before) -> not due; missed -> due
    expect(dueAutomatic("morning", "2026-12-08", "2026-12-07")).toBe(false);
    expect(dueAutomatic("morning", "2026-12-08", "2026-12-06")).toBe(true);
    expect(dueAutomatic("morning", "2026-12-08", undefined)).toBe(true);
  });
});
