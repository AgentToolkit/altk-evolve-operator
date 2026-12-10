import { describe, it, expect } from "vitest";
import { cadence } from "./RetentionWorkspace";
describe("schedule descriptions for nontechnical readers", () => {
  it("describes daily and weekly times without requiring cron knowledge", () => {
    expect(cadence({ schedule: "0 2 * * *", timeZone: "Etc/UTC" })).toBe(
      "Every day at 2:00 AM (UTC)",
    );
    expect(cadence({ schedule: "30 14 * * 1", timeZone: "Etc/UTC" })).toBe(
      "Every Monday at 2:30 PM (UTC)",
    );
    expect(cadence({ schedule: "0 0 * * 7", timeZone: "Etc/UTC" })).toBe(
      "Every Sunday at 12:00 AM (UTC)",
    );
  });
  it("does not expose unsupported cron expressions or invent their meaning", () => {
    expect(
      cadence({ schedule: "*/15 9-17 * * 1-5", timeZone: "Etc/UTC" }),
    ).toBe("Custom schedule (UTC)");
    expect(cadence({})).toBe("Schedule time not provided");
  });
});
