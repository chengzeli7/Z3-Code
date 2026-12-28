import { describe, expect, it } from "vite-plus/test";

import {
  formatBubbleTime,
  formatDayAwareTimestamp,
  formatUpcomingTimestamp,
} from "./timestampFormat";

describe("timestamps in an explicit time zone", () => {
  // 23:00 UTC on July 1 is 7 PM on July 1 in New York, whatever the host zone.
  const now = Date.parse("2026-07-01T23:00:00.000Z");
  const zone = "America/New_York";

  it("picks relative days from the calendar in that zone", () => {
    expect(formatUpcomingTimestamp("2026-07-02T00:30:00.000Z", "12-hour", now, zone)).not.toMatch(
      /tomorrow/,
    );
    expect(formatUpcomingTimestamp("2026-07-02T05:30:00.000Z", "12-hour", now, zone)).toMatch(
      /^tomorrow at /,
    );
    expect(formatDayAwareTimestamp("2026-07-01T03:30:00.000Z", "12-hour", now, zone)).toMatch(
      /^yesterday at /,
    );
  });
});

describe("chat bubble clock", () => {
  it("uses local zero-padded hours without a day period", () => {
    for (const time of ["00:09", "09:05", "12:09", "13:09", "23:59"]) {
      expect(formatBubbleTime(`2026-07-01T${time}:00`)).toBe(time);
    }
    expect(formatBubbleTime("invalid")).toBe("");
  });

  it("keeps the date boundary in the same zone as the clock", () => {
    const now = Date.parse("2026-07-01T16:10:00Z");
    const label = (iso: string) => formatDayAwareTimestamp(iso, "bubble", now, "Asia/Shanghai");
    expect(label("2026-07-01T15:59:00Z")).toBe("yesterday at 23:59");
    expect(label("2026-07-01T16:09:00Z")).toBe("00:09");
  });
});
