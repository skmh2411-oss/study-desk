import "fake-indexeddb/auto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { db, saveEntity, setPreferences, trashEntity } from "../src/db";
import { createBackup } from "../src/exchange";
import {
  startCardRun,
  resumeCardRun,
  gradeInRun,
  getStudyRun,
  undoRunGrade,
  setCardDisplay,
  runComplete,
  startQuizRun,
  answerInRun,
  resumeQuizRun,
  nextQuizQuestion,
  endStudyRun,
  rated,
} from "../src/studyRuns";
import type { Flashcard, Question } from "../src/models";
const options = {
  display: "slides" as const,
  mode: "due" as const,
  exam: "",
  subject: "",
};
async function card(id: string) {
  return saveEntity({
    kind: "card",
    id,
    question: `架空の問題${id}`,
    answer: "架空の解答",
  }) as Promise<Flashcard>;
}
async function question(id: string) {
  return saveEntity({
    kind: "question",
    id,
    question: `架空の設問${id}`,
    choices: ["○", "×"],
    answer: "○",
    cause: "知識不足",
  }) as Promise<Question>;
}
beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});
afterEach(() => {
  vi.restoreAllMocks();
});
describe("local review checkpoint transactions", () => {
  it("limits a short session and restores only ungraded position without adding history", async () => {
    const cards = await Promise.all(
      Array.from({ length: 7 }, (_, i) => card(`c${i}`)),
    );
    let run = await startCardRun(cards, options, 5);
    expect(run.cards).toHaveLength(5);
    run = await gradeInRun(run, run.cards[0], 3);
    const persisted = await getStudyRun("cards");
    expect(persisted!.index).toBe(1);
    expect(persisted!.display).toBe("slides");
    const resumed = await resumeCardRun(run.id);
    expect(resumed.run.index).toBe(1);
    expect(rated(resumed.run, cards[0].id)).toBe(3);
    expect((await db.records.get(cards[0].id))!.history).toHaveLength(1);
    await expect(gradeInRun(run, run.cards[1], 3)).rejects.toThrow("別の画面");
  });
  it("commits exactly one concurrent grade and one checkpoint", async () => {
    const c = await card("one");
    const run = await startCardRun([c], options, 0);
    const results = await Promise.allSettled([
      gradeInRun(run, c, 3),
      gradeInRun(run, c, 4),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await db.records.get(c.id))!.history).toHaveLength(1);
    expect(Object.keys((await getStudyRun("cards"))!.ratings)).toHaveLength(1);
  });
  it("rolls back the grade and outbox if checkpoint saving fails", async () => {
    const c = await card("one");
    const run = await startCardRun([c], options, 0);
    const outbox = await db.outbox.toArray();
    vi.spyOn(db.syncMeta, "put").mockRejectedValueOnce(new Error("disk full"));
    await expect(gradeInRun(run, c, 3)).rejects.toThrow("disk full");
    expect(await db.records.get(c.id)).toEqual(c);
    expect(await db.outbox.toArray()).toEqual(outbox);
    expect((await getStudyRun("cards"))!.revision).toBe(run.revision);
  });
  it("preserves history and FSRS when refreshing changed and removed pending cards", async () => {
    const a = await card("a"),
      b = await card("b"),
      c = await card("c");
    let run = await startCardRun([a, b, c], options, 0);
    run = await gradeInRun(run, a, 3);
    await saveEntity({ ...b, answer: "訂正された架空の解答" }, b.version);
    await trashEntity(c.id);
    const result = await resumeCardRun(run.id);
    expect(result.changed).toBe(1);
    expect(result.removed).toBe(1);
    expect(result.run.cards.map((c) => c.id)).toEqual(["a", "b"]);
    expect(result.run.cards[1].answer).toBe("訂正された架空の解答");
    expect((await db.records.get(a.id))!.history).toHaveLength(1);
  });
  it("undoes one last grade, preserves content and increases version/outbox", async () => {
    const c = await card("a");
    let run = await startCardRun([c], options, 0);
    run = await gradeInRun(run, c, 4);
    expect(runComplete(run)).toBe(true);
    run = await undoRunGrade(run);
    const restored = (await db.records.get(c.id)) as Flashcard;
    expect(restored.history).toEqual(c.history);
    expect(restored.fsrs).toEqual(c.fsrs);
    expect(restored.question).toBe(c.question);
    expect(restored.version).toBe(c.version + 2);
    expect((await db.outbox.get(c.id))!.version).toBe(restored.version);
    expect(runComplete(run)).toBe(false);
    expect(run.undo).toBeUndefined();
    await expect(undoRunGrade(run)).rejects.toThrow("取り消せる");
  });
  it("rejects undo after another edit, without overwriting that edit", async () => {
    const c = await card("a");
    const run = await gradeInRun(await startCardRun([c], options, 0), c, 3);
    const changed = await saveEntity({
      ...(await db.records.get(c.id)),
      kind: "card",
      answer: "別画面の修正",
    });
    await expect(undoRunGrade(run)).rejects.toThrow("更新されています");
    expect(await db.records.get(c.id)).toEqual(changed);
  });
  it("keeps layout across resume and does not replace an unfinished run", async () => {
    const c = await card("a");
    let run = await startCardRun([c], options, 0);
    run = await setCardDisplay(run, "list");
    await expect(startCardRun([c], options, 0)).rejects.toThrow("中断した");
    expect((await resumeCardRun(run.id)).run.display).toBe("list");
  });
  it("ends the queue explicitly while leaving recorded learning data intact", async () => {
    const a = await card("a"),
      b = await card("b");
    let run = await startCardRun([a, b], options, 0);
    run = await gradeInRun(run, a, 2);
    const records = await db.records.toArray();
    await endStudyRun(run);
    expect(await db.records.toArray()).toEqual(records);
    expect(runComplete((await getStudyRun("cards"))!)).toBe(true);
    await expect(gradeInRun(run, b, 3)).rejects.toThrow("別の画面");
  });
  it("respects the global new-card limit during a resumed run", async () => {
    const a = await card("a"),
      b = await card("b");
    await setPreferences({ dailyNewLimit: 1 });
    let run = await startCardRun([a, b], options, 0);
    run = await gradeInRun(run, a, 3);
    await expect(gradeInRun(run, b, 3)).rejects.toThrow("上限");
    expect((await db.records.get(b.id))!.history).toHaveLength(0);
    expect((await getStudyRun("cards"))!.revision).toBe(run.revision);
  });
  it("handles prototype-like legacy IDs and excludes checkpoints from backups", async () => {
    const c = await card("__proto__");
    const run = await gradeInRun(await startCardRun([c], options, 0), c, 3);
    expect(rated(run, c.id)).toBe(3);
    expect(runComplete((await getStudyRun("cards"))!)).toBe(true);
    expect(await createBackup()).not.toContain("learning-run:v1");
  });
});
describe("quiz checkpoint transactions", () => {
  it("keeps a saved answer across resume and prevents duplicate attempts", async () => {
    const a = await question("a"),
      b = await question("b");
    let run = await startQuizRun([a, b], 5);
    run = await answerInRun(run, "×");
    const resumed = await resumeQuizRun(run.id);
    expect(resumed.run.response).toBe("×");
    await expect(answerInRun(resumed.run, "○")).rejects.toThrow(
      "回答できません",
    );
    expect(await db.records.where("kind").equals("attempt").count()).toBe(1);
    expect((await db.records.get(a.id))!.wrongCount).toBe(1);
    run = await nextQuizQuestion(resumed.run);
    expect(run.questions[run.index].id).toBe("b");
    expect(run.response).toBeNull();
  });
  it("rejects stale concurrent answers and guards unselected choices", async () => {
    const q = await question("a");
    const run = await startQuizRun([q], 0);
    await expect(answerInRun(run, "invalid")).rejects.toThrow("回答できません");
    const results = await Promise.allSettled([
      answerInRun(run, "○"),
      answerInRun(run, "×"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.records.where("kind").equals("attempt").count()).toBe(1);
  });
  it("rolls back attempts and wrong counts when checkpoint saving fails", async () => {
    const q = await question("a");
    const run = await startQuizRun([q], 0);
    vi.spyOn(db.syncMeta, "put").mockRejectedValueOnce(new Error("disk full"));
    await expect(answerInRun(run, "×")).rejects.toThrow("disk full");
    expect(await db.records.where("kind").equals("attempt").count()).toBe(0);
    expect(await db.records.get(q.id)).toEqual(q);
  });
  it("refreshes edited unasked questions and skips trashed questions without false answers", async () => {
    const a = await question("a"),
      b = await question("b"),
      c = await question("c");
    let run = await startQuizRun([a, b, c], 0);
    run = await answerInRun(run, "○");
    run = await nextQuizQuestion(run);
    await trashEntity(b.id);
    await saveEntity({ ...c, answer: "×" }, c.version);
    const resumed = await resumeQuizRun(run.id);
    expect(resumed.removed).toBe(1);
    expect(resumed.changed).toBe(1);
    expect(resumed.run.questions[resumed.run.index].id).toBe("c");
    expect(resumed.run.questions[resumed.run.index].answer).toBe("×");
    expect(await db.records.where("kind").equals("attempt").count()).toBe(1);
  });
  it("rejects advance before answering and completes only after the final answer", async () => {
    const q = await question("a");
    let run = await startQuizRun([q], 0);
    await expect(nextQuizQuestion(run)).rejects.toThrow("回答して");
    run = await answerInRun(run, "○");
    expect(runComplete(run)).toBe(false);
    run = await nextQuizQuestion(run);
    expect(runComplete(run)).toBe(true);
    expect((await getStudyRun("quiz"))!.index).toBe(1);
  });
});
