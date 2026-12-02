import { describe, expect, it } from "vitest";
import {
  calendarDuration,
  historyDuration,
  monthDate,
  monthlyHistory,
  shiftMonth,
} from "../src/history";
import type { Session } from "../src/models";
const session = (id: string, ranges: number[][], deleted = false): Session => ({
  id,
  kind: "session",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  version: 1,
  targetId: "example",
  subjectId: "",
  unitId: "",
  method: "テキスト",
  memo: "",
  segments: ranges.map(([start, end]) => ({ start, end })),
  minutes: ranges.reduce((sum, [a, b]) => sum + (b - a) / 60000, 0),
  ...(deleted ? { deletedAt: new Date().toISOString() } : {}),
});
const local = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();
describe("monthly learning history", () => {
  it("allocates a record spanning months to its actual days without changing it", () => {
    const row = session("cross", [
        [local(2026, 11, 30, 23, 50), local(2026, 12, 1, 0, 20)],
      ]),
      before = structuredClone(row);
    const november = monthlyHistory([row], "2026-11")!,
      december = monthlyHistory([row], "2026-12")!;
    expect(november.totalMinutes).toBe(10);
    expect(december.totalMinutes).toBe(20);
    expect(december.days[0].minutes).toBe(20);
    expect(december.records[0].minutes).toBe(20);
    expect(november.records.length).toBe(1);
    expect(december.records.length).toBe(1);
    expect(row).toEqual(before);
  });
  it("excludes paused gaps and clips both sides of the selected month", () => {
    const row = session("paused", [
      [local(2026, 11, 30, 23, 50), local(2026, 12, 1, 0, 10)],
      [local(2026, 12, 1, 2), local(2026, 12, 1, 2, 30)],
      [local(2026, 12, 31, 23, 50), local(2027, 1, 1, 0, 20)],
    ]);
    const result = monthlyHistory([row], "2026-12")!;
    expect(result.totalMinutes).toBe(50);
    expect(result.studyDays).toBe(2);
    expect(result.records).toHaveLength(1);
    expect(result.days[0].minutes).toBe(40);
    expect(result.days[30].minutes).toBe(10);
  });
  it("uses Gregorian leap years and a Monday-first calendar", () => {
    expect(monthlyHistory([], "2024-02")!.days).toHaveLength(29);
    expect(monthlyHistory([], "2024-02")!.offset).toBe(3);
    expect(monthlyHistory([], "2026-02")!.days).toHaveLength(28);
    expect(monthlyHistory([], "2026-02")!.offset).toBe(6);
    expect(monthlyHistory([], "2026-04")!.days).toHaveLength(30);
  });
  it("aggregates multiple records and omits trash and records outside the month", () => {
    const records = [
      session("first", [[local(2026, 12, 2, 10), local(2026, 12, 2, 11)]]),
      session("second", [[local(2026, 12, 2, 12), local(2026, 12, 2, 12, 30)]]),
      session(
        "trash",
        [[local(2026, 12, 2, 14), local(2026, 12, 2, 15)]],
        true,
      ),
      session("other", [[local(2026, 11, 2, 10), local(2026, 11, 2, 11)]]),
    ];
    const summary = monthlyHistory(records, "2026-12")!;
    expect(summary.totalMinutes).toBe(90);
    expect(summary.studyDays).toBe(1);
    expect(summary.records).toHaveLength(2);
  });
  it("keeps seconds and shows sub-minute days without rounding them to a full minute", () => {
    const result = monthlyHistory(
      [session("seconds", [[local(2026, 12, 2), local(2026, 12, 2) + 30500]])],
      "2026-12",
    )!;
    expect(result.totalMinutes).toBeCloseTo(30.5 / 60);
    expect(historyDuration(result.totalMinutes)).toBe("0分30秒");
    expect(calendarDuration(result.totalMinutes)).toBe("<1分");
    expect(calendarDuration(90.5)).toBe("1:30");
    expect(historyDuration(90 + 1 / 60)).toBe("1時間30分1秒");
    expect(calendarDuration(0)).toBe("—");
  });
  it("handles actual elapsed time through daylight-saving changes in the local timezone", () => {
    const start = local(2026, 3, 8, 0),
      end = local(2026, 3, 8, 4);
    expect(
      monthlyHistory([session("dst", [[start, end]])], "2026-03")!.totalMinutes,
    ).toBe((end - start) / 60000);
  });
  it("navigates across years and refuses invalid or out-of-range month values", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("9999-12", 1)).toBeNull();
    expect(shiftMonth("1000-01", -1)).toBeNull();
    for (const invalid of [
      "",
      "2026-13",
      "2026-00",
      "2026-2",
      "0000-01",
      "999-12",
      "not-a-month",
    ]) {
      expect(monthDate(invalid)).toBeNull();
      expect(monthlyHistory([], invalid)).toBeNull();
    }
  });
});
