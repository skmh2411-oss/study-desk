// @vitest-environment jsdom
import "fake-indexeddb/auto";
import React, { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useLiveQuery } from "dexie-react-hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as storage from "../src/db";
import { db, saveEntity, saveReferenceSite } from "../src/db";
import { NotesView, CardsView, PracticeView } from "../src/Learning";
import { ReferenceManager } from "../src/ReferenceManager";
import { ConversationTransfer } from "../src/ConversationTransfer";
import { BulkStudio } from "../src/BulkStudio";
import { ChatGPTPanel } from "../src/ChatGPTPanel";
import { SettingsView } from "../src/Settings";
import App from "../src/App";
import { useActionFocus, useReturnPoint } from "../src/navigation";
import type { Entity } from "../src/models";

let root: Root;
let host: HTMLDivElement;
let revealed: HTMLElement[];
let position: number;
const onError = vi.fn();

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 15));
  });
}
async function render(ui: ReactNode) {
  await act(async () => root.render(ui));
  await flush();
}
async function click(element: HTMLElement) {
  await act(async () => element.click());
  await flush();
}
function button(text: string, within: ParentNode = host) {
  const found = Array.from(
    within.querySelectorAll<HTMLButtonElement>("button"),
  ).find((b) => b.textContent?.trim() === text);
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}
function field(text: string, within: ParentNode = host) {
  const label = Array.from(within.querySelectorAll("label")).find((l) =>
    l.textContent?.trim().startsWith(text),
  );
  const input = label?.querySelector<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
  >("input,textarea,select");
  if (!input) throw new Error(`Missing field: ${text}`);
  return input;
}
async function change(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
) {
  await act(async () => {
    const proto =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : element instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      }),
    );
  });
  await flush();
}
const scope = { targetId: "", subjectId: "", unitId: "" };
const packet = JSON.stringify({
  format: "study-desk-learning",
  schemaVersion: 1,
  items: [
    {
      kind: "card",
      question: "架空の確認事項は？",
      answer: "架空の答え",
      originalText: "架空の確認事項には架空の答えを使う。",
    },
  ],
});
async function notes(count = 12) {
  for (let n = 0; n < count; n++)
    await saveEntity({
      kind: "note",
      id: `note-${n}`,
      title: `操作確認ノート${n}`,
      body: `架空の本文${n}`,
      ...scope,
    } as any);
}
async function cards(count = 12) {
  for (let n = 0; n < count; n++)
    await saveEntity({
      kind: "card",
      id: `card-${n}`,
      question: `架空の問い${n}`,
      answer: `架空の答え${n}`,
      ...scope,
    } as any);
}
async function questions(count = 3) {
  for (let n = 0; n < count; n++)
    await saveEntity({
      kind: "question",
      id: `question-${n}`,
      question: `架空の設問${n}`,
      answer: "○",
      choices: ["○", "×"],
      ...scope,
    } as any);
}
function CardsHarness() {
  const entities = useLiveQuery(() => db.records.toArray(), [], []);
  return <CardsView entities={entities} onError={onError} />;
}
function NotesHarness() {
  const entities = useLiveQuery(() => db.records.toArray(), [], []);
  return <NotesView entities={entities} onError={onError} />;
}

beforeEach(async () => {
  vi.restoreAllMocks();
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  await Promise.all(db.tables.map((table) => table.clear()));
  localStorage.clear();
  onError.mockClear();
  revealed = [];
  position = 0;
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    get: () => position,
  });
  Object.defineProperty(window, "scrollX", { configurable: true, value: 0 });
  Object.defineProperty(window, "scrollTo", {
    configurable: true,
    value: vi.fn((o: ScrollToOptions) => {
      position = o.top || 0;
    }),
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(function (this: HTMLElement) {
      revealed.push(this);
    }),
  });
  vi.spyOn(window, "confirm").mockReturnValue(true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await new Promise((resolve) => setTimeout(resolve, 5));
});

describe("intentional navigation without changing learning data", () => {
  it("does not move focus during ordinary typing, and can reveal the same view twice", async () => {
    function Harness() {
      const [ref, show] = useActionFocus<HTMLDivElement>();
      const [text, setText] = useState("");
      return (
        <>
          <button onClick={() => show()}>開く</button>
          <div ref={ref} tabIndex={-1}>
            <input value={text} onChange={(e) => setText(e.target.value)} />
          </div>
        </>
      );
    }
    await render(<Harness />);
    expect(revealed).toHaveLength(0);
    await click(button("開く"));
    expect(document.activeElement?.tagName).toBe("DIV");
    const input = host.querySelector("input")!;
    input.focus();
    await change(input, "入力中");
    expect(document.activeElement).toBe(input);
    expect(revealed).toHaveLength(1);
    await click(button("開く"));
    expect(revealed).toHaveLength(2);
  });

  it("restores a remounted trigger and document position", async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      const origin = useReturnPoint();
      return open ? (
        <button
          onClick={() => {
            setOpen(false);
            origin.restore();
          }}
        >
          戻る
        </button>
      ) : (
        <button
          data-focus-key="item"
          onClick={(e) => {
            origin.capture(e.currentTarget);
            setOpen(true);
          }}
        >
          選ぶ
        </button>
      );
    }
    await render(<Harness />);
    position = 960;
    await click(button("選ぶ"));
    position = 0;
    await click(button("戻る"));
    expect(position).toBe(960);
    expect(document.activeElement).toBe(button("選ぶ"));
  });

  it("reveals a selected note and keeps all persisted records unchanged", async () => {
    await notes();
    const before = await db.records.toArray();
    await render(<NotesHarness />);
    const selected = host.querySelector<HTMLButtonElement>(
      '[data-focus-key="note:note-11"]',
    )!;
    await click(selected);
    const detail = host.querySelector('[aria-label="選択したノート"]')!;
    expect(document.activeElement).toBe(detail);
    expect(revealed.at(-1)).toBe(detail);
    expect(
      host.querySelector(".notes-view")?.classList.contains("has-note"),
    ).toBe(true);
    expect(detail.textContent).toContain("架空の本文11");
    expect(await db.records.toArray()).toEqual(before);
  });

  it("returns to a focusable review region when the start button becomes disabled", async () => {
    function Harness() {
      const [open, setOpen] = useState(false),
        [done, setDone] = useState(false);
      const origin = useReturnPoint();
      return open ? (
        <button
          onClick={() => {
            setDone(true);
            setOpen(false);
            origin.restore();
          }}
        >
          終了
        </button>
      ) : (
        <div tabIndex={-1} aria-label="復帰先">
          <button
            disabled={done}
            data-focus-key="review"
            onClick={(e) => {
              origin.capture(e.currentTarget);
              setOpen(true);
            }}
          >
            開始
          </button>
        </div>
      );
    }
    await render(<Harness />);
    await click(button("開始"));
    await click(button("終了"));
    expect(button("開始").disabled).toBe(true);
    expect(document.activeElement).toBe(
      host.querySelector('[aria-label="復帰先"]'),
    );
  });

  it("returns to the same note, search text, inner list offset and document offset", async () => {
    await notes();
    await render(<NotesHarness />);
    const search = host.querySelector<HTMLInputElement>(
      '[aria-label="ノートを検索"]',
    )!;
    await change(search, "操作確認");
    const list = host.querySelector<HTMLElement>(".notes-list")!;
    list.scrollTop = 260;
    position = 180;
    const selected = host.querySelector<HTMLButtonElement>(
      '[data-focus-key="note:note-10"]',
    )!;
    // Explicit event targets also work when a touch browser does not focus tapped buttons.
    document.body.focus();
    await click(selected);
    list.scrollTop = 0;
    position = 900;
    await click(button("ノート一覧に戻る"));
    expect(document.activeElement).toBe(selected);
    expect(search.value).toBe("操作確認");
    expect(list.scrollTop).toBe(260);
    expect(position).toBe(180);
  });

  it("reveals a new note without focusing a text input", async () => {
    await render(<NotesHarness />);
    await click(button("新規ノート"));
    expect(await db.records.count()).toBe(1);
    expect(document.activeElement).toBe(
      host.querySelector('[aria-label="選択したノート"]'),
    );
    expect(document.activeElement?.tagName).not.toMatch(/INPUT|TEXTAREA/);
  });

  it("preserves the caret and scroll during note autosave", async () => {
    await notes(1);
    await render(<NotesHarness />);
    await click(
      host.querySelector<HTMLButtonElement>('[data-focus-key="note:note-0"]')!,
    );
    await click(button("編集する"));
    const input = field("タイトル") as HTMLInputElement;
    input.focus();
    const count = revealed.length;
    await change(input, "操作確認ノートの更新");
    expect((await db.records.get("note-0"))?.title).toBe(
      "操作確認ノートの更新",
    );
    expect(document.activeElement).toBe(input);
    expect(revealed).toHaveLength(count);
  });

  it("retains a failed draft when leaving it is declined", async () => {
    await notes(1);
    await render(<NotesHarness />);
    await click(
      host.querySelector<HTMLButtonElement>('[data-focus-key="note:note-0"]')!,
    );
    await click(button("編集する"));
    vi.spyOn(storage, "saveEntity").mockRejectedValueOnce(
      new Error("保存テスト失敗"),
    );
    await change(field("タイトル"), "未保存の下書き");
    vi.mocked(window.confirm).mockReturnValue(false);
    await click(button("ノート一覧に戻る"));
    expect(
      host.querySelector(".notes-view")?.classList.contains("has-note"),
    ).toBe(true);
    expect((field("タイトル") as HTMLInputElement).value).toBe(
      "未保存の下書き",
    );
    expect(localStorage.getItem("study-desk-note-recovery:note-0")).toContain(
      "未保存の下書き",
    );
    expect((await db.records.get("note-0"))?.title).toBe("操作確認ノート0");
  });

  it("reveals a lower card's editor and returns to that card", async () => {
    await cards();
    const data = await db.records.toArray();
    await render(<CardsView entities={data} onError={onError} />);
    const trigger = host.querySelector<HTMLButtonElement>(
      '[data-focus-key="card-edit:card-11"]',
    )!;
    position = 1600;
    await click(trigger);
    expect(document.activeElement).toBe(
      host.querySelector('[aria-label="カード編集画面"]'),
    );
    await click(button("閉じる"));
    expect(document.activeElement).toBe(trigger);
    expect(position).toBe(1600);
    expect(await db.records.toArray()).toEqual(data);
  });

  it("reveals the first and next review card and returns to the start control", async () => {
    await cards(2);
    const data = await db.records.toArray();
    await render(<CardsView entities={data} onError={onError} />);
    await click(button("1問ずつ"));
    position = 700;
    await click(button("復習を始める"));
    const first = document.activeElement;
    expect(first?.textContent).toContain("架空の問い");
    const count = revealed.length;
    await click(host.querySelector<HTMLButtonElement>(".card-face")!);
    expect(revealed).toHaveLength(count);
    await click(button("普通"));
    expect(revealed.length).toBeGreaterThan(count);
    expect(document.activeElement?.textContent).toContain("架空の問い");
    await click(button("カード一覧"));
    expect(document.activeElement).toBe(button("復習を始める"));
    expect(position).toBe(700);
    expect(await db.records.count()).toBe(2);
  });

  it("reveals the exercise editor and quiz question independently", async () => {
    await questions();
    const data = await db.records.toArray();
    await render(<PracticeView entities={data} onError={onError} />);
    const trigger = host.querySelector<HTMLButtonElement>(
      '[data-focus-key="question-edit:question-2"]',
    )!;
    await click(trigger);
    expect(document.activeElement).toBe(
      host.querySelector('[aria-label="問題編集画面"]'),
    );
    await click(button("閉じる"));
    expect(document.activeElement).toBe(trigger);
    await click(button("小テストを始める"));
    expect(document.activeElement?.textContent).toContain("架空の設問0");
    await click(button("○"));
    await click(button("次の問題"));
    expect(document.activeElement?.textContent).toContain("架空の設問1");
    await click(button("演習一覧に戻る"));
    expect(document.activeElement).toBe(button("小テストを始める"));
  });

  it("reveals an existing reference editor and restores its edit button", async () => {
    await saveReferenceSite({
      name: "架空の参照先",
      url: "https://example.com/",
      targetId: "",
      priority: 1,
    });
    await render(<ReferenceManager entities={[]} onError={onError} />);
    await flush();
    const before = await db.referenceSites.toArray();
    const trigger = button("編集");
    position = 880;
    await click(trigger);
    expect(document.activeElement?.tagName).toBe("FORM");
    expect(document.activeElement?.textContent).toContain("参照先を編集");
    await click(button("編集をやめる"));
    expect(document.activeElement).toBe(trigger);
    expect(position).toBe(880);
    expect(await db.referenceSites.toArray()).toEqual(before);
  });

  it("moves from parsed GPT materials to their preview without importing records", async () => {
    await render(<ConversationTransfer entities={[]} onError={onError} />);
    const input = host.querySelectorAll<HTMLTextAreaElement>("textarea");
    await change(input[input.length - 1], packet);
    await click(button("貼り付けた内容を読み込む"));
    expect(document.activeElement?.textContent).toContain("保存前プレビュー");
    await click(button("選んだ素材の保存前プレビュー"));
    expect(document.activeElement).toBe(
      host.querySelector('[aria-label="GPT素材の保存前プレビュー"]'),
    );
    expect(await db.records.count()).toBe(0);
  });

  it("keeps invalid GPT input feedback visible and prevents saving", async () => {
    await render(<ConversationTransfer entities={[]} onError={onError} />);
    const inputs = host.querySelectorAll<HTMLTextAreaElement>("textarea");
    await change(inputs[inputs.length - 1], "{bad json");
    await click(button("貼り付けた内容を読み込む"));
    expect(document.activeElement?.textContent).toContain(
      "読み込めませんでした",
    );
    expect(await db.records.count()).toBe(0);
  });

  it("reveals bulk candidates and final confirmation, retaining preview-only behavior", async () => {
    await render(<BulkStudio entities={[]} onError={onError} />);
    await change(field("素材のテキスト"), "Q: 架空の問い\nA: 架空の答え");
    await click(button("素材から候補を作る"));
    expect(document.activeElement?.textContent).toContain(
      "候補を選んで修正する",
    );
    await click(button("選択した候補を検証する"));
    expect(document.activeElement).toBe(
      host.querySelector('[aria-label="一括保存の最終確認"]'),
    );
    expect(await db.records.count()).toBe(0);
  });

  it("reveals generated prompts without granting copy approval or sending data", async () => {
    await render(<ChatGPTPanel entities={[]} onError={onError} />);
    await click(button("選択した内容で依頼文を作成"));
    expect(document.activeElement?.tagName).toBe("LABEL");
    expect(document.activeElement?.textContent).toContain("送信前の確認");
    expect(button("依頼文をコピー").disabled).toBe(true);
    expect(await db.records.count()).toBe(0);
  });

  it("reveals a backup preview and never restores without approval", async () => {
    await render(
      <SettingsView entities={[]} onError={onError} onClose={() => {}} />,
    );
    await click(button("バックアップ"));
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "バックアップ",
    );
    const { createBackup } = await import("../src/exchange");
    await change(field("またはJSONを貼り付け"), await createBackup());
    await click(button("内容を検証・プレビュー"));
    expect(document.activeElement).toBe(
      host.querySelector('[aria-label="バックアップ復元のプレビュー"]'),
    );
    expect(await db.records.count()).toBe(0);
  });

  it("reveals menu destinations and restores the page position after settings", async () => {
    await notes(1);
    await render(<App />);
    position = 1200;
    await click(button("ノート", host.querySelector(".mobile-nav")!));
    expect(document.activeElement).toBe(host.querySelector("main"));
    await click(
      host.querySelector<HTMLButtonElement>('[data-focus-key="note:note-0"]')!,
    );
    position = 480;
    const settings =
      host.querySelector<HTMLButtonElement>('[aria-label="設定"]')!;
    await click(settings);
    expect(document.activeElement).toBe(host.querySelector("main"));
    position = 0;
    await click(button("閉じる"));
    expect(position).toBe(480);
    expect(document.activeElement).toBe(settings);
    expect(
      host.querySelector(".notes-view")?.classList.contains("has-note"),
    ).toBe(true);
    expect(host.querySelector(".page-content")?.hasAttribute("hidden")).toBe(
      false,
    );
  });

  it("guards every menu exit when both note persistence and recovery storage fail", async () => {
    await notes(1);
    await render(<App />);
    const nav = host.querySelector(".mobile-nav")!;
    await click(button("ノート", nav));
    await click(
      host.querySelector<HTMLButtonElement>('[data-focus-key="note:note-0"]')!,
    );
    await click(button("編集する"));
    vi.spyOn(storage, "saveEntity").mockRejectedValueOnce(
      new Error("保存テスト失敗"),
    );
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("退避テスト失敗");
    });
    await change(field("タイトル"), "メモリ上だけの下書き");
    vi.mocked(window.confirm).mockReturnValue(false);
    await click(button("ホーム", nav));
    expect((field("タイトル") as HTMLInputElement).value).toBe(
      "メモリ上だけの下書き",
    );
    expect(window.confirm).toHaveBeenLastCalledWith(
      "未保存の変更があります。画面を切り替えますか？",
    );
    await click(host.querySelector<HTMLButtonElement>('[aria-label="設定"]')!);
    await click(button("暗記", nav));
    expect(host.querySelector(".page-content")?.hasAttribute("hidden")).toBe(
      true,
    );
    await click(button("閉じる"));
    expect((field("タイトル") as HTMLInputElement).value).toBe(
      "メモリ上だけの下書き",
    );
    expect((await db.records.get("note-0"))?.title).toBe("操作確認ノート0");
    vi.mocked(window.confirm).mockReturnValue(true);
    await click(button("ホーム", nav));
    expect(host.querySelector(".notes-view")).toBeNull();
  });

  it("reveals a generated plan without applying or replacing saved tasks", async () => {
    const exam = new Date();
    exam.setDate(exam.getDate() + 30);
    await saveEntity({
      kind: "target",
      id: "target-a",
      title: "架空試験",
      goalMinutes: 600,
      examDate: exam.toISOString().slice(0, 10),
    } as any);
    await saveEntity({
      kind: "subject",
      id: "subject-a",
      title: "架空科目",
      targetId: "target-a",
      requiredMinutes: 600,
    } as any);
    await render(<App />);
    await click(button("計画", host.querySelector(".mobile-nav")!));
    const before = await db.records.toArray();
    await click(button("計画案をプレビュー"));
    expect(document.activeElement).toBe(
      host.querySelector('[aria-label="新しい計画案"]'),
    );
    expect(await db.records.toArray()).toEqual(before);
  });

  it("opens a planning form without focusing its input and returns to the add button", async () => {
    await render(<App />);
    await click(button("計画", host.querySelector(".mobile-nav")!));
    const trigger = button("学習対象を追加");
    position = 550;
    await click(trigger);
    expect(document.activeElement?.tagName).toBe("FORM");
    await click(button("閉じる"));
    expect(document.activeElement).toBe(trigger);
    expect(position).toBe(550);
    expect(await db.records.count()).toBe(0);
  });
});

function tab(label: string) {
  const found = Array.from(
    host.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
  ).find((t) => t.textContent?.startsWith(label));
  if (!found) throw new Error(`Missing subject tab: ${label}`);
  return found;
}
async function classifiedCards() {
  for (const id of ["a", "b"]) {
    await saveEntity({
      kind: "target",
      id: `exam-${id}`,
      title: `架空試験${id}`,
      goalMinutes: 60,
    } as any);
    await saveEntity({
      kind: "subject",
      id: `subject-${id}`,
      title: "法務",
      targetId: `exam-${id}`,
    } as any);
    await saveEntity({
      kind: "card",
      id: `scoped-${id}`,
      question: `試験${id}の確認事項`,
      answer: `試験${id}の答え`,
      targetId: `exam-${id}`,
      subjectId: `subject-${id}`,
    } as any);
  }
  await saveEntity({
    kind: "card",
    id: "unassigned",
    question: "未分類の確認事項",
    answer: "未分類の答え",
  } as any);
}

describe("card answers, subjects and review layouts", () => {
  it("opens and closes an answer from the initial list without writing any record", async () => {
    await cards(2);
    const before = await db.records.toArray();
    await render(<CardsHarness />);
    expect(host.querySelector('[aria-label="解答"]')).toBeNull();
    const face = host.querySelector<HTMLButtonElement>(".card-face")!;
    await click(face);
    expect(face.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector('[aria-label="解答"]')?.textContent).toContain(
      "架空の答え0",
    );
    await click(face);
    expect(host.querySelector('[aria-label="解答"]')).toBeNull();
    expect(await db.records.toArray()).toEqual(before);
  });

  it("separates identically named subjects by exam and keeps unclassified cards visible", async () => {
    await classifiedCards();
    await render(<CardsHarness />);
    expect(tab("架空試験a / 法務")).toBeTruthy();
    expect(tab("架空試験b / 法務")).toBeTruthy();
    await change(field("試験・学習対象"), "exam-a");
    await click(tab("法務"));
    expect(host.querySelectorAll(".card-face")).toHaveLength(1);
    expect(host.querySelector(".card-question")?.textContent).toBe(
      "試験aの確認事項",
    );
    await change(field("試験・学習対象"), "exam-b");
    await click(tab("法務"));
    expect(host.querySelector(".card-question")?.textContent).toBe(
      "試験bの確認事項",
    );
    await change(field("試験・学習対象"), "");
    await click(tab("未分類"));
    expect(host.querySelector(".card-question")?.textContent).toBe(
      "未分類の確認事項",
    );
    expect((await db.records.get("unassigned"))?.subjectId || "").toBe("");
  });

  it("supports keyboard navigation of subject tabs", async () => {
    await classifiedCards();
    await render(<CardsHarness />);
    const first = tab("すべて");
    first.focus();
    await act(async () => {
      first.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    await flush();
    expect(tab("架空試験a / 法務").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tab("架空試験a / 法務"));
    expect(host.querySelector(".card-question")?.textContent).toBe(
      "試験aの確認事項",
    );
  });

  it("browses one question at a time without recording a review", async () => {
    await cards(2);
    const before = await db.records.toArray();
    await render(<CardsHarness />);
    await click(button("1問ずつ"));
    expect(host.querySelectorAll(".card-face")).toHaveLength(1);
    await click(host.querySelector<HTMLButtonElement>(".card-face")!);
    await click(button("次の問題"));
    expect(host.querySelector(".card-question")?.textContent).toContain(
      "問い1",
    );
    expect(host.querySelector('[aria-label="解答"]')).toBeNull();
    await click(button("前の問題"));
    expect(host.querySelector(".card-question")?.textContent).toContain(
      "問い0",
    );
    expect(await db.records.toArray()).toEqual(before);
  });

  it("records each card once in a scrolling review without jumping to the top", async () => {
    await cards(2);
    await render(<CardsHarness />);
    await click(button("復習を始める"));
    const faces = host.querySelectorAll<HTMLButtonElement>(".card-face");
    expect(faces).toHaveLength(2);
    await click(faces[0]);
    const count = revealed.length;
    position = 620;
    const normal = button("普通");
    await act(async () => {
      normal.click();
      normal.click();
    });
    await flush();
    expect(((await db.records.get("card-0")) as any).history).toHaveLength(1);
    expect(revealed.length).toBe(count);
    expect(position).toBe(620);
    expect(host.textContent).toContain("記録済み：普通");
    await click(faces[1]);
    await click(button("簡単"));
    expect(host.textContent).toContain("今回の復習が終わりました");
    expect(((await db.records.get("card-1")) as any).history).toHaveLength(1);
  });

  it("advances the slideshow on evaluation and preserves progress when changing layouts", async () => {
    await cards(2);
    await render(<CardsHarness />);
    await click(button("復習を始める"));
    await click(host.querySelector<HTMLButtonElement>(".card-face")!);
    await click(button("普通"));
    await click(button("1問ずつ"));
    expect(host.querySelector(".card-question")?.textContent).toContain(
      "問い1",
    );
    expect(host.querySelector('[aria-label="解答"]')).toBeNull();
    await click(host.querySelector<HTMLButtonElement>(".card-face")!);
    await click(button("難しい"));
    expect(host.textContent).toContain("今回の復習が終わりました");
    expect(((await db.records.get("card-0")) as any).history).toHaveLength(1);
    expect(((await db.records.get("card-1")) as any).history).toHaveLength(1);
  });

  it("keeps the revealed question when a stale review is rejected", async () => {
    await cards(1);
    await render(<CardsHarness />);
    await click(button("1問ずつ"));
    await click(button("復習を始める"));
    const card = await db.records.get("card-0");
    await act(async () => {
      await saveEntity(
        { ...card!, answer: "別の画面で更新した答え" } as any,
        card!.version,
      );
    });
    await flush();
    await click(host.querySelector<HTMLButtonElement>(".card-face")!);
    await click(button("普通"));
    expect(onError).toHaveBeenCalled();
    expect(((await db.records.get("card-0")) as any).history).toHaveLength(0);
    expect(host.querySelector(".card-question")?.textContent).toContain(
      "問い0",
    );
    expect(host.querySelector('[aria-label="解答"]')).not.toBeNull();
  });

  it("honors the global daily cap even when another exam and card type are filtered out", async () => {
    await classifiedCards();
    const { defaultPreferences } = await import("../src/models");
    const { reviewCard } = await import("../src/review");
    await db.settings.put({ ...defaultPreferences, dailyNewLimit: 1 });
    const first = await db.records.get("scoped-a");
    await reviewCard(first!.id, first!.version, 3);
    await render(<CardsHarness />);
    await change(field("試験・学習対象"), "exam-b");
    expect(host.querySelector(".card-question")?.textContent).toContain(
      "試験b",
    );
    expect(button("復習を始める").disabled).toBe(true);
  });

  it("previews bulk classification and changes only the selected card after approval", async () => {
    await classifiedCards();
    const before = await db.records.get("unassigned");
    await render(<CardsHarness />);
    await click(host.querySelector<HTMLElement>(".card-tools summary")!);
    await click(button("まとめて分類"));
    await click(
      host.querySelector<HTMLInputElement>(
        '[aria-label="分類する：未分類の確認事項"]',
      )!,
    );
    await change(field("分類先の試験"), "exam-a");
    await change(field("分類先の科目"), "subject-a");
    await click(button("分類の変更案を確認"));
    expect(document.activeElement).toBe(
      host.querySelector('[aria-label="分類変更のプレビュー"]'),
    );
    expect(await db.records.get("unassigned")).toEqual(before);
    await click(button("この内容で分類を変更"));
    const after = (await db.records.get("unassigned")) as any;
    expect(after.targetId).toBe("exam-a");
    expect(after.subjectId).toBe("subject-a");
    expect(after.question).toBe(before!.question);
    expect(after.history).toEqual((before as any).history);
    expect((await db.records.get("scoped-b"))?.subjectId).toBe("subject-b");
  });

  it("invalidates a classification preview after its destination changes", async () => {
    await classifiedCards();
    await render(<CardsHarness />);
    await click(host.querySelector<HTMLElement>(".card-tools summary")!);
    await click(button("まとめて分類"));
    await click(button("絞り込み中のカードをすべて選択"));
    await change(field("分類先の試験"), "exam-a");
    await change(field("分類先の科目"), "subject-a");
    await click(button("分類の変更案を確認"));
    await change(field("分類先の試験"), "exam-b");
    expect(
      host.querySelector('[aria-label="分類変更のプレビュー"]'),
    ).toBeNull();
    expect((await db.records.get("unassigned"))?.subjectId || "").toBe("");
  });

  it("uses the selected exam and subject for a new card without changing existing cards", async () => {
    await classifiedCards();
    const before = await db.records.toArray();
    await render(<CardsHarness />);
    await change(field("試験・学習対象"), "exam-a");
    await click(tab("法務"));
    await click(button("カード作成"));
    const editor = host.querySelector('[aria-label="カード編集画面"]')!;
    expect((field("学習対象", editor) as HTMLSelectElement).value).toBe(
      "exam-a",
    );
    expect((field("科目", editor) as HTMLSelectElement).value).toBe(
      "subject-a",
    );
    expect(await db.records.toArray()).toEqual(before);
  });

  it("does not revive a closed session when an outstanding grade finishes", async () => {
    await cards(2);
    await render(<CardsHarness />);
    await click(button("復習を始める"));
    const review = await import("../src/review"),
      realReview = review.reviewCard;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(review, "reviewCard").mockImplementationOnce(async (...args) => {
      await held;
      return realReview(...args);
    });
    await click(host.querySelector<HTMLButtonElement>(".card-face")!);
    await click(button("普通"));
    expect(button("1問ずつ").disabled).toBe(true);
    await click(button("カード一覧"));
    expect(button("復習を始める").disabled).toBe(true);
    await act(async () => {
      release();
      await held;
    });
    await flush();
    expect(host.querySelector('[aria-label="カードの復習"]')).toBeNull();
    expect(((await db.records.get("card-0")) as any).history).toHaveLength(1);
    expect(button("復習を始める").disabled).toBe(false);
    await click(button("復習を始める"));
    expect(host.querySelector(".card-question")?.textContent).toContain(
      "問い1",
    );
  });

  it("keeps a valid question visible after the last slide is removed", async () => {
    await cards(2);
    await render(<CardsHarness />);
    await click(button("1問ずつ"));
    await click(button("次の問題"));
    expect(host.querySelector(".card-question")?.textContent).toContain(
      "問い1",
    );
    await click(button("ゴミ箱"));
    expect(host.querySelector(".card-question")?.textContent).toContain(
      "問い0",
    );
    expect(button("次の問題").disabled).toBe(true);
    expect(button("前の問題").disabled).toBe(true);
  });

  it("records cards with legacy prototype-like IDs without treating them as already reviewed", async () => {
    for (const id of ["__proto__", "constructor"])
      await saveEntity({
        kind: "card",
        id,
        question: `架空の問い${id}`,
        answer: "答え",
      } as any);
    await render(<CardsHarness />);
    await click(button("復習を始める"));
    const faces = host.querySelectorAll<HTMLButtonElement>(".card-face");
    await click(faces[0]);
    await click(button("普通"));
    await click(faces[1]);
    await click(button("普通"));
    expect(host.textContent).toContain("今回の復習が終わりました");
    for (const id of ["__proto__", "constructor"])
      expect(((await db.records.get(id)) as any).history).toHaveLength(1);
  });
});
