import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, saveEntity } from "../src/db";
import {
  applyCardClassification,
  cardScope,
  previewCardClassification,
  scopedCards,
  UNCLASSIFIED,
} from "../src/cardScope";
import { createEmptyCard, reviewQueue } from "../src/review";
import type { Flashcard } from "../src/models";

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});
async function seed() {
  for (const id of ["a", "b"]) {
    await saveEntity({
      kind: "target",
      id,
      title: `架空試験${id}`,
      goalMinutes: 60,
    } as any);
    await saveEntity({
      kind: "subject",
      id: `s-${id}`,
      title: "同名科目",
      targetId: id,
    } as any);
    await saveEntity({
      kind: "unit",
      id: `u-${id}`,
      title: "架空単元",
      targetId: id,
      subjectId: `s-${id}`,
    } as any);
    await saveEntity({
      kind: "card",
      id: `c-${id}`,
      question: `架空の問い${id}`,
      answer: "架空の答え",
      targetId: id,
      subjectId: `s-${id}`,
      unitId: `u-${id}`,
      source: "架空資料",
      noteId: "linked-note",
      history: [{ at: "2026-11-29T10:00:00Z", rating: 3 }],
    } as any);
  }
  return db.records.toArray();
}
describe("subject classification and scoped review safety", () => {
  it("keeps subject IDs distinct and marks orphan or mismatched scopes as unclassified", async () => {
    const entities = await seed();
    const a = entities.find((e) => e.id === "c-a") as Flashcard;
    const b = entities.find((e) => e.id === "c-b") as Flashcard;
    expect(scopedCards([a, b], entities, "a", "s-a").map((c) => c.id)).toEqual([
      "c-a",
    ]);
    const mismatch = { ...a, subjectId: "s-b" };
    expect(cardScope(mismatch, entities).subject).toBeUndefined();
    expect(scopedCards([mismatch], entities, "a", UNCLASSIFIED)).toHaveLength(
      1,
    );
    expect(
      cardScope(
        a,
        entities.map((e) =>
          e.id === "a" ? { ...e, deletedAt: new Date().toISOString() } : e,
        ),
      ).target,
    ).toBeUndefined();
  });
  it("does not write during preview and preserves content, history and FSRS on approval", async () => {
    const entities = await seed();
    const before = await db.records.toArray();
    const preview = previewCardClassification(entities, ["c-a"], "b", "s-b");
    expect(preview.cards[0].clearsUnit).toBe(true);
    expect(await db.records.toArray()).toEqual(before);
    expect(await applyCardClassification(preview)).toBe(1);
    const after = (await db.records.get("c-a")) as Flashcard;
    const old = before.find((e) => e.id === "c-a") as Flashcard;
    expect(after.targetId).toBe("b");
    expect(after.subjectId).toBe("s-b");
    expect(after.unitId).toBe("");
    for (const field of [
      "question",
      "answer",
      "source",
      "noteId",
      "history",
      "fsrs",
      "createdAt",
    ])
      expect(after[field]).toEqual(old[field]);
    expect(after.version).toBe(old.version + 1);
    expect(await db.records.get("c-b")).toEqual(
      before.find((e) => e.id === "c-b"),
    );
  });
  it("preserves the unit and version when the card is already in the chosen subject", async () => {
    const entities = await seed();
    const before = await db.records.get("c-a");
    const preview = previewCardClassification(entities, ["c-a"], "a", "s-a");
    expect(preview.cards[0].clearsUnit).toBe(false);
    expect(await applyCardClassification(preview)).toBe(0);
    expect(await db.records.get("c-a")).toEqual(before);
  });
  it("rejects a stale card without partially updating another selected card or its outbox", async () => {
    const entities = await seed();
    const preview = previewCardClassification(
      entities,
      ["c-a", "c-b"],
      "b",
      "s-b",
    );
    const b = await db.records.get("c-b");
    await saveEntity({ ...b!, answer: "別画面の変更" } as any, b!.version);
    const before = await db.records.toArray(),
      outbox = await db.outbox.toArray();
    await expect(applyCardClassification(preview)).rejects.toThrow(
      "カードが変更",
    );
    expect(await db.records.toArray()).toEqual(before);
    expect(await db.outbox.toArray()).toEqual(outbox);
  });
  it("rejects a changed destination and an invalid cross-exam subject", async () => {
    const entities = await seed();
    expect(() =>
      previewCardClassification(entities, ["c-a"], "a", "s-b"),
    ).toThrow();
    const preview = previewCardClassification(entities, ["c-a"], "b", "s-b");
    const subject = await db.records.get("s-b");
    await saveEntity(
      { ...subject!, title: "変更後の科目" } as any,
      subject!.version,
    );
    const before = await db.records.get("c-a");
    await expect(applyCardClassification(preview)).rejects.toThrow(
      "分類先が変更",
    );
    expect(await db.records.get("c-a")).toEqual(before);
  });
  it("uses global introductions for a filtered subject and card type", () => {
    const now = new Date();
    const fresh = {
      id: "fresh",
      history: [],
      fsrs: createEmptyCard(now),
    } as unknown as Flashcard;
    const introduced = {
      ...fresh,
      id: "elsewhere",
      history: [{ at: now.toISOString(), rating: 3 }],
      deletedAt: now.toISOString(),
    };
    expect(
      reviewQueue([fresh], "new", 1, "", now, [fresh, introduced]),
    ).toHaveLength(0);
  });
});
