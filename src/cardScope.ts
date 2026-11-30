import { db, saveEntity } from "./db";
import type { Entity, Flashcard } from "./models";

export const UNCLASSIFIED = "__unclassified__";

/** Resolve only valid exam/subject pairs; names are never classification keys. */
export function cardScope(card: Entity, entities: Entity[]) {
  const target = entities.find(
    (e) => e.kind === "target" && e.id === card.targetId && !e.deletedAt,
  );
  const subject =
    target &&
    entities.find(
      (e) =>
        e.kind === "subject" &&
        e.id === card.subjectId &&
        e.targetId === target.id &&
        !e.deletedAt,
    );
  return { target, subject };
}

export function scopedCards(
  cards: Flashcard[],
  entities: Entity[],
  targetId: string,
  subjectId: string,
) {
  const targets = new Map(
    entities
      .filter((e) => e.kind === "target" && !e.deletedAt)
      .map((e) => [e.id, e]),
  );
  const subjects = new Map(
    entities
      .filter((e) => e.kind === "subject" && !e.deletedAt)
      .map((e) => [e.id, e]),
  );
  return cards.filter((card) => {
    const target = targets.get(card.targetId || "");
    const candidate = subjects.get(card.subjectId || "");
    const scope = {
      target,
      subject:
        target && candidate?.targetId === target.id ? candidate : undefined,
    };
    return (
      (!targetId ||
        (targetId === UNCLASSIFIED
          ? !scope.target
          : scope.target?.id === targetId)) &&
      (!subjectId ||
        (subjectId === UNCLASSIFIED
          ? !scope.subject
          : scope.subject?.id === subjectId))
    );
  });
}

export interface CardClassificationPreview {
  target: { id: string; version: number; title: string };
  subject: { id: string; version: number; title: string };
  cards: {
    id: string;
    version: number;
    question: string;
    from: string;
    clearsUnit: boolean;
  }[];
}

export function previewCardClassification(
  entities: Entity[],
  ids: string[],
  targetId: string,
  subjectId: string,
): CardClassificationPreview {
  const target = entities.find(
    (e) => e.kind === "target" && e.id === targetId && !e.deletedAt,
  );
  const subject = entities.find(
    (e) =>
      e.kind === "subject" &&
      e.id === subjectId &&
      !e.deletedAt &&
      e.targetId === targetId,
  );
  if (!target || !subject)
    throw new Error("試験と、その試験に対応する科目を選択してください。");
  const unique = [...new Set(ids)];
  if (!unique.length) throw new Error("分類するカードを選択してください。");
  return {
    target: {
      id: target.id,
      version: target.version,
      title: target.title || "",
    },
    subject: {
      id: subject.id,
      version: subject.version,
      title: subject.title || "",
    },
    cards: unique.map((id) => {
      const card = entities.find(
        (e) => e.kind === "card" && e.id === id && !e.deletedAt,
      ) as Flashcard | undefined;
      if (!card)
        throw new Error(
          "選択したカードが変更されています。選び直してください。",
        );
      const scope = cardScope(card, entities);
      return {
        id,
        version: card.version,
        question: card.question,
        from: [
          scope.target?.title || "試験未分類",
          scope.subject?.title || "科目未分類",
        ].join(" / "),
        clearsUnit:
          !!card.unitId &&
          (card.targetId !== targetId || card.subjectId !== subjectId),
      };
    }),
  };
}

/** Apply only the approved fields, atomically, after checking every version. */
export async function applyCardClassification(
  preview: CardClassificationPreview,
) {
  return db.transaction("rw", [db.records, db.outbox], async () => {
    const target = await db.records.get(preview.target.id);
    const subject = await db.records.get(preview.subject.id);
    if (
      !target ||
      target.kind !== "target" ||
      target.deletedAt ||
      target.version !== preview.target.version ||
      !subject ||
      subject.kind !== "subject" ||
      subject.deletedAt ||
      subject.version !== preview.subject.version ||
      subject.targetId !== target.id
    )
      throw new Error(
        "分類先が変更されています。プレビューを作成し直してください。",
      );
    if (
      !preview.cards.length ||
      new Set(preview.cards.map((c) => c.id)).size !== preview.cards.length
    )
      throw new Error("分類するカードの指定が不正です。");
    const cards: Flashcard[] = [];
    for (const row of preview.cards) {
      const card = await db.records.get(row.id);
      if (
        !card ||
        card.kind !== "card" ||
        card.deletedAt ||
        card.version !== row.version
      )
        throw new Error(
          "カードが変更されています。プレビューを作成し直してください。",
        );
      cards.push(card as Flashcard);
    }
    let count = 0;
    for (const card of cards) {
      if (card.targetId === target.id && card.subjectId === subject.id)
        continue;
      await saveEntity(
        { ...card, targetId: target.id, subjectId: subject.id, unitId: "" },
        card.version,
      );
      count++;
    }
    return count;
  });
}
