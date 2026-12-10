import { describe, expect, it } from "vitest";
import { ANALYST_SCHEDULE_TEXT, dubaiTime, nextAnalystRun } from "../src/schedule";

describe("the AI Analyst's schedule shown on the desk", () => {
  it("runs every day at 02:00 Dubai time, weekends included", () => {
    expect(ANALYST_SCHEDULE_TEXT).toBe("every day at 02:00 Dubai time");
    // Friday 11 Dec 2026, 10:00 Dubai (06:00 UTC) → next run Saturday 12 Dec, 02:00 Dubai.
    expect(dubaiTime(nextAnalystRun(new Date("2026-12-11T06:00:00Z")))).toBe("Sat 12 Dec, 02:00");
    // Saturday 12 Dec, 03:00 Dubai → Sunday 13 Dec, 02:00 Dubai.
    expect(dubaiTime(nextAnalystRun(new Date("2026-12-11T23:00:00Z")))).toBe("Sun 13 Dec, 02:00");
  });
});
