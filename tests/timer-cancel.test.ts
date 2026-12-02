import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, saveEntity, getPreferences } from "../src/db";
import { cancelTimer, finishTimer, pauseTimer, startTimer } from "../src/timer";
import type { TimerState } from "../src/models";
beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});
async function target() {
  return saveEntity({
    kind: "target",
    title: "検証用の架空試験",
    goalMinutes: 60,
  } as any);
}
describe("discarding the active timer", () => {
  it.each([
    ["stopwatch", "focus"],
    ["countdown", "focus"],
    ["pomodoro", "focus"],
    ["pomodoro", "break"],
  ] as const)(
    "cancels %s/%s without adding or altering saved data",
    async (mode, phase) => {
      const exam = await target();
      await saveEntity({
        kind: "session",
        targetId: exam.id,
        segments: [{ start: 1000, end: 61000 }],
        minutes: 1,
        method: "手動",
        memo: "保持する架空記録",
      } as any);
      const timer = await startTimer(
        { targetId: exam.id, mode, phase },
        100000,
      );
      const records = await db.records.toArray(),
        outbox = await db.outbox.toArray(),
        prefs = await getPreferences();
      await cancelTimer(timer.token);
      expect(await db.timers.get("active")).toBeUndefined();
      expect(await db.records.toArray()).toEqual(records);
      expect(await db.outbox.toArray()).toEqual(outbox);
      expect(await getPreferences()).toEqual(prefs);
    },
  );
  it("cancels a persisted paused timer and allows a fresh start", async () => {
    const exam = await target(),
      active = await startTimer({ targetId: exam.id }, 1000);
    await pauseTimer(active.token, 61000);
    await db.close();
    await db.open();
    const recovered = (await db.timers.get("active"))!;
    expect(recovered.runningSince).toBeNull();
    await cancelTimer(recovered.token);
    const next = await startTimer({ targetId: exam.id }, 100000);
    expect(next.token).not.toBe(active.token);
    expect(await db.records.where("kind").equals("session").count()).toBe(0);
  });
  it("rejects a stale token without discarding another active measurement", async () => {
    const exam = await target(),
      old = await startTimer({ targetId: exam.id }, 1000);
    await cancelTimer(old.token);
    const current = await startTimer({ targetId: exam.id }, 100000);
    await expect(cancelTimer(old.token)).rejects.toThrow("変更されています");
    expect(await db.timers.get("active")).toEqual(current);
  });
  it.each(["cancel-first", "save-first"])(
    "serializes save/cancel races (%s)",
    async (order) => {
      const exam = await target(),
        timer = await startTimer({ targetId: exam.id }, 1000);
      const results = await Promise.allSettled(
        order === "cancel-first"
          ? [cancelTimer(timer.token), finishTimer(timer.token, 61000)]
          : [finishTimer(timer.token, 61000), cancelTimer(timer.token)],
      );
      expect(results[0].status).toBe("fulfilled");
      expect(results[1].status).toBe("rejected");
      expect(await db.records.where("kind").equals("session").count()).toBe(
        order === "save-first" ? 1 : 0,
      );
      expect(await db.timers.count()).toBe(0);
    },
  );
  it("refuses cancellation after the measurement has already been saved", async () => {
    const exam = await target(),
      timer = await startTimer({ targetId: exam.id }, 1000),
      saved = await finishTimer(timer.token, 61000);
    await expect(cancelTimer(timer.token)).rejects.toThrow();
    expect(await db.records.get(saved!.id)).toEqual(saved);
  });
});
