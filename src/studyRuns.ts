import { db, saveEntity } from "./db";
import { today, type Flashcard, type Question } from "./models";
import { reviewCard, type ReviewMode } from "./review";

// Local navigation checkpoints, deliberately excluded from backup and cloud sync.
// Each answer and its checkpoint commit together, including after a reload.
interface RunBase {
  id: string;
  revision: number;
  index: number;
  updatedAt: string;
  ended: boolean;
}
export interface CardRun extends RunBase {
  kind: "cards";
  cards: Flashcard[];
  ratings: Record<string, number>;
  display: "list" | "slides";
  mode: ReviewMode;
  exam: string;
  subject: string;
  undo?: { before: Flashcard; afterVersion: number };
}
export interface QuizRun extends RunBase {
  kind: "quiz";
  questions: Question[];
  response: string | null;
}
export type StudyRun = CardRun | QuizRun;
const key = (kind: StudyRun["kind"]) => `learning-run:v1:${kind}`;
export const rated = (run: CardRun, id: string) =>
  Object.hasOwn(run.ratings, id) ? run.ratings[id] : undefined;
export function runComplete(run: StudyRun) {
  return (
    run.ended ||
    (run.kind === "cards"
      ? run.cards.every((c) => rated(run, c.id))
      : run.index >= run.questions.length)
  );
}
export async function getStudyRun<K extends StudyRun["kind"]>(kind: K) {
  const value = (await db.syncMeta.get(key(kind)))?.value as
    StudyRun | undefined;
  if (
    !value ||
    value.kind !== kind ||
    typeof value.id !== "string" ||
    !Number.isInteger(value.revision)
  )
    return undefined;
  return value as Extract<StudyRun, { kind: K }>;
}
async function assertCurrent<T extends StudyRun>(run: T): Promise<T> {
  const stored = await getStudyRun(run.kind);
  if (
    !stored ||
    stored.id !== run.id ||
    stored.revision !== run.revision ||
    stored.ended
  )
    throw new Error(
      "別の画面で学習が進みました。一覧に戻り、続きから再開してください。",
    );
  return stored as T;
}
async function put<T extends StudyRun>(run: T): Promise<T> {
  const next = {
    ...run,
    revision: run.revision + 1,
    updatedAt: new Date().toISOString(),
  };
  await db.syncMeta.put({ key: key(run.kind), value: next });
  return next;
}
export async function startCardRun(
  cards: Flashcard[],
  options: Pick<CardRun, "display" | "mode" | "exam" | "subject">,
  limit: number,
) {
  return db.transaction("rw", [db.records, db.syncMeta], async () => {
    const previous = await getStudyRun("cards");
    if (previous && !runComplete(previous))
      throw new Error("中断した復習があります。続きから再開してください。");
    if (![0, 5, 10, 20].includes(limit))
      throw new Error("出題数を選び直してください。");
    const selected = cards.slice(0, limit || undefined);
    if (!selected.length) throw new Error("復習するカードがありません。");
    for (const c of selected) {
      const live = await db.records.get(c.id);
      if (
        !live ||
        live.deletedAt ||
        live.kind !== "card" ||
        live.version !== c.version
      )
        throw new Error("カードが更新されました。読み直してください。");
    }
    return put<CardRun>({
      ...options,
      kind: "cards",
      id: crypto.randomUUID(),
      revision: 0,
      index: 0,
      updatedAt: "",
      ended: false,
      cards: structuredClone(selected),
      ratings: Object.create(null),
    });
  });
}
export async function resumeCardRun(id: string) {
  return db.transaction("rw", [db.records, db.syncMeta], async () => {
    const run = await getStudyRun("cards");
    if (!run || run.id !== id || runComplete(run))
      throw new Error("再開できる復習がありません。");
    let changed = 0,
      removed = 0;
    const cards: Flashcard[] = [];
    for (const old of run.cards) {
      if (rated(run, old.id)) {
        cards.push(old);
        continue;
      }
      const live = (await db.records.get(old.id)) as Flashcard | undefined;
      if (!live || live.deletedAt || live.kind !== "card") {
        removed++;
        continue;
      }
      if (live.version !== old.version) changed++;
      cards.push(live);
    }
    const next = await put({
      ...run,
      cards,
      index: Math.max(
        0,
        cards.findIndex((c) => !rated(run, c.id)),
      ),
    });
    return { run: next, changed, removed };
  });
}
export async function setCardDisplay(
  run: CardRun,
  display: CardRun["display"],
) {
  return db.transaction("rw", db.syncMeta, async () => {
    await assertCurrent(run);
    return put({
      ...run,
      display,
      index: Math.max(
        0,
        run.cards.findIndex((c) => !rated(run, c.id)),
      ),
    });
  });
}
export async function gradeInRun(
  run: CardRun,
  card: Flashcard,
  rating: number,
) {
  return db.transaction(
    "rw",
    [db.records, db.outbox, db.settings, db.syncMeta],
    async () => {
      await assertCurrent(run);
      const selected = run.cards.find((c) => c.id === card.id);
      if (!selected || selected.version !== card.version || rated(run, card.id))
        throw new Error("このカードは評価済み、または更新されています。");
      const saved = (await reviewCard(
        card.id,
        card.version,
        rating,
      )) as Flashcard;
      const ratings = Object.assign(Object.create(null), run.ratings, {
        [card.id]: rating,
      });
      const next = {
        ...run,
        cards: run.cards.map((c) => (c.id === saved.id ? saved : c)),
        ratings,
        undo: { before: card, afterVersion: saved.version },
      };
      next.index = Math.max(
        0,
        next.cards.findIndex((c) => !rated(next, c.id)),
      );
      return put(next);
    },
  );
}
export async function undoRunGrade(run: CardRun) {
  return db.transaction(
    "rw",
    [db.records, db.outbox, db.syncMeta],
    async () => {
      await assertCurrent(run);
      if (!run.undo) throw new Error("取り消せる評価がありません。");
      const { before, afterVersion } = run.undo;
      const current = (await db.records.get(before.id)) as
        Flashcard | undefined;
      if (!current || current.deletedAt || current.version !== afterVersion)
        throw new Error("評価後にカードが更新されています。取り消せません。");
      const saved = (await saveEntity(
        { ...current, fsrs: before.fsrs, history: before.history },
        afterVersion,
      )) as Flashcard;
      const ratings = Object.assign(Object.create(null), run.ratings);
      delete ratings[before.id];
      return put({
        ...run,
        cards: run.cards.map((c) => (c.id === saved.id ? saved : c)),
        ratings,
        index: run.cards.findIndex((c) => c.id === saved.id),
        undo: undefined,
      });
    },
  );
}
export async function startQuizRun(questions: Question[], limit: number) {
  return db.transaction("rw", [db.records, db.syncMeta], async () => {
    const previous = await getStudyRun("quiz");
    if (previous && !runComplete(previous))
      throw new Error("中断した小テストがあります。続きから再開してください。");
    if (![0, 5, 10, 20].includes(limit))
      throw new Error("出題数を選び直してください。");
    const selected = questions.slice(0, limit || undefined);
    if (!selected.length) throw new Error("出題する問題がありません。");
    for (const q of selected) {
      const live = await db.records.get(q.id);
      if (
        !live ||
        live.deletedAt ||
        live.kind !== "question" ||
        live.version !== q.version
      )
        throw new Error("問題が更新されました。読み直してください。");
    }
    return put<QuizRun>({
      kind: "quiz",
      id: crypto.randomUUID(),
      revision: 0,
      index: 0,
      updatedAt: "",
      ended: false,
      questions: structuredClone(selected),
      response: null,
    });
  });
}
export async function resumeQuizRun(id: string) {
  return db.transaction("rw", [db.records, db.syncMeta], async () => {
    const run = await getStudyRun("quiz");
    if (!run || run.id !== id || runComplete(run))
      throw new Error("再開できる小テストがありません。");
    let changed = 0,
      removed = 0;
    const questions: Question[] = run.questions.slice(0, run.index);
    for (const old of run.questions.slice(run.index)) {
      if (old.id === run.questions[run.index]?.id && run.response !== null) {
        questions.push(old);
        continue;
      }
      const live = (await db.records.get(old.id)) as Question | undefined;
      if (!live || live.deletedAt || live.kind !== "question") {
        removed++;
        continue;
      }
      if (live.version !== old.version) changed++;
      questions.push(live);
    }
    return { run: await put({ ...run, questions }), changed, removed };
  });
}
export async function answerInRun(run: QuizRun, choice: string) {
  return db.transaction(
    "rw",
    [db.records, db.outbox, db.syncMeta],
    async () => {
      await assertCurrent(run);
      const current = run.questions[run.index];
      if (
        !current ||
        run.response !== null ||
        !current.choices.includes(choice)
      )
        throw new Error("この問題には回答できません。");
      const q = (await db.records.get(current.id)) as Question | undefined;
      if (
        !q ||
        q.kind !== "question" ||
        q.deletedAt ||
        q.version !== current.version
      )
        throw new Error("問題が更新されました。一覧から再開してください。");
      await saveEntity({
        kind: "attempt",
        questionId: q.id,
        targetId: q.targetId || "",
        subjectId: q.subjectId || "",
        unitId: q.unitId || "",
        total: 1,
        correct: Number(choice === q.answer),
        cause: choice === q.answer ? "" : q.cause,
        date: today(),
      });
      if (choice !== q.answer)
        await saveEntity({ ...q, wrongCount: q.wrongCount + 1 }, q.version);
      return put({ ...run, response: choice });
    },
  );
}
export async function nextQuizQuestion(run: QuizRun) {
  return db.transaction("rw", db.syncMeta, async () => {
    await assertCurrent(run);
    if (run.response === null)
      throw new Error("回答してから次へ進んでください。");
    return put({ ...run, index: run.index + 1, response: null });
  });
}
export async function endStudyRun(run: StudyRun) {
  return db.transaction("rw", db.syncMeta, async () => {
    await assertCurrent(run);
    return put({ ...run, ended: true });
  });
}
export const resumeMessage = (changed: number, removed: number) =>
  changed || removed
    ? `更新された教材${changed}件を再読込し、削除済みの教材${removed}件を今回の出題から除きました。`
    : "続きから再開しました。";
