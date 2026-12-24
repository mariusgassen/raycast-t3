import { describe, expect, it } from "vitest";
import { timeText } from "./text";

describe("timeText", () => {
  const today = (hour: number) => new Date().setHours(hour, 5, 0, 0);

  it("follows the setting, whatever the system prefers", () => {
    expect(timeText(today(15), "24-hour", "en-US")).toBe("15:05");
    expect(timeText(today(0), "24-hour", "en-US")).toBe("00:05");
    expect(timeText(today(15), "12-hour", "de-DE")).toMatch(/^0?3:05\sPM$/);
    expect(timeText(today(15), "locale", "de-DE")).toBe("15:05");
    expect(timeText(today(15), "locale", "en-US")).toMatch(/^0?3:05\sPM$/);
  });

  it("adds the date to another day", () => {
    expect(timeText(new Date(2020, 0, 2, 15, 5).getTime(), "24-hour", "en-US")).toBe("Jan 2, 15:05");
  });
});
