import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLiveQuery } from "dexie-react-hooks";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import {
  BookOpen,
  Plus,
  Search,
  Star,
  Check,
  RotateCcw,
  Brain,
  ChevronLeft,
} from "lucide-react";
import { db, saveEntity, trashEntity } from "./db";
import { SourceDetails } from "./SourceDetails";
import {
  useActionFocus,
  useReturnPoint,
  useRevealOnChange,
} from "./navigation";
import {
  UNCLASSIFIED,
  cardScope,
  scopedCards,
  previewCardClassification,
  applyCardClassification,
  type CardClassificationPreview,
} from "./cardScope";
import { referenceInstructions } from "./references";
import { applyImport, type ImportPreview } from "./exchange";
import {
  buildCardCreationPrompt,
  previewGeneratedCards,
  type CardScope,
} from "./cardAssist";
import {
  type Entity,
  type Note,
  type Flashcard,
  type Question,
  type Attempt,
  today,
} from "./models";
import {
  createEmptyCard,
  reviewQueue,
  type ReviewMode,
  asCards,
} from "./review";
import {
  getStudyRun,
  runComplete,
  rated,
  startCardRun,
  resumeCardRun,
  gradeInRun,
  undoRunGrade,
  setCardDisplay,
  endStudyRun,
  startQuizRun,
  resumeQuizRun,
  answerInRun,
  nextQuizQuestion,
  resumeMessage,
  type CardRun,
  type QuizRun,
} from "./studyRuns";
type Props = {
  entities: Entity[];
  onError: (e: unknown) => void;
  onBulk?: () => void;
};
const active = (entities: Entity[], kind: string) =>
  entities.filter((e) => e.kind === kind && !e.deletedAt);
const tags = (s: string) =>
  s
    .split(/[,、]/)
    .map((x) => x.trim())
    .filter(Boolean);
const confirmEdit = () =>
  window.confirm(
    "この内容の編集と保存を開始します。既存の内容への変更を許可しますか？",
  );
export function SafeMarkdown({ children }: { children: string }) {
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        skipHtml
        components={{
          table: ({ children }) => (
            <div
              className="markdown-table-scroll"
              role="region"
              aria-label="表（横にスクロールできます）"
              tabIndex={0}
            >
              <table>{children}</table>
            </div>
          ),
          img: ({ alt }) => (
            <span className="muted">
              [画像：{alt || "外部画像は自動読み込みしません"}]
            </span>
          ),
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ),
        }}
      >
        {children}
      </Markdown>
    </div>
  );
}
function Field({ title, children }: { title: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{title}</span>
      {children}
    </label>
  );
}
function Classification({
  entities,
  value,
  onChange,
}: {
  entities: Entity[];
  value: { targetId?: string; subjectId?: string; unitId?: string };
  onChange: (v: {
    targetId: string;
    subjectId: string;
    unitId: string;
  }) => void;
}) {
  return (
    <div className="grid">
      <Field title="学習対象">
        <select
          value={value.targetId || ""}
          onChange={(e) =>
            onChange({ targetId: e.target.value, subjectId: "", unitId: "" })
          }
        >
          <option value="">未分類</option>
          {active(entities, "target").map((e) => (
            <option key={e.id} value={e.id}>
              {e.title}
            </option>
          ))}
        </select>
      </Field>
      <Field title="科目">
        <select
          value={value.subjectId || ""}
          onChange={(e) =>
            onChange({
              targetId: value.targetId || "",
              subjectId: e.target.value,
              unitId: "",
            })
          }
        >
          <option value="">未分類</option>
          {active(entities, "subject")
            .filter((e) => e.targetId === value.targetId)
            .map((e) => (
              <option key={e.id} value={e.id}>
                {e.title}
              </option>
            ))}
        </select>
      </Field>
      <Field title="単元">
        <select
          value={value.unitId || ""}
          onChange={(e) =>
            onChange({
              targetId: value.targetId || "",
              subjectId: value.subjectId || "",
              unitId: e.target.value,
            })
          }
        >
          <option value="">未分類</option>
          {active(entities, "unit")
            .filter((e) => e.subjectId === value.subjectId && !!value.subjectId)
            .map((e) => (
              <option key={e.id} value={e.id}>
                {e.title}
              </option>
            ))}
        </select>
      </Field>
    </div>
  );
}
const recoveryPrefix = "study-desk-note-recovery:";
function recoverableNotes(): { key: string; draft: Partial<Note> }[] {
  try {
    return Object.keys(localStorage)
      .filter((k) => k.startsWith(recoveryPrefix))
      .flatMap((key) => {
        try {
          const draft = JSON.parse(
            localStorage.getItem(key) || "null",
          ) as Partial<Note>;
          return draft?.kind === "note" &&
            typeof draft.title === "string" &&
            typeof draft.body === "string"
            ? [{ key, draft }]
            : [];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}
const blankNote = (): Partial<Note> => ({
  kind: "note",
  id: crypto.randomUUID(),
  title: "無題のノート",
  body: "",
  targetId: "",
  subjectId: "",
  unitId: "",
  tags: [],
  bookmark: false,
  importance: 3,
  source: "",
  verifiedOn: today(),
});
export function NotesView({
  entities,
  onError,
  registerLeave,
}: Props & {
  registerLeave?: (guard: (() => Promise<boolean>) | null) => void;
}) {
  const [query, setQuery] = useState(""),
    [selected, setSelected] = useState<string | null>(null),
    [draft, setDraft] = useState<Partial<Note> | null>(null),
    [status, setStatus] = useState(""),
    [template, setTemplate] = useState("free");
  const [noteCard, setNoteCard] = useState<Partial<Flashcard> | null>(null);
  const [noteCardBusy, setNoteCardBusy] = useState(false);
  const noteCardLock = useRef(false);
  const [noteCardRef, showNoteCard] = useActionFocus<HTMLDivElement>();
  useEffect(() => {
    setNoteCard(null);
  }, [selected]);
  const queue = useRef(Promise.resolve()),
    version = useRef<number | undefined>(undefined),
    failed = useRef(false),
    draftId = useRef(""),
    pending = useRef(0),
    generation = useRef(0);
  const [recoveries, setRecoveries] = useState(recoverableNotes);
  const notes = active(entities, "note") as Note[];
  const selectedNote = notes.find((n) => n.id === selected);
  const viewing = draft || selectedNote;
  const [detailRef, showDetail] = useActionFocus<HTMLDivElement>();
  const origin = useReturnPoint();
  const canLeave = useCallback(async () => {
    await queue.current;
    if (noteCardLock.current) return false;
    if (
      noteCard &&
      (noteCard.question || noteCard.answer) &&
      !window.confirm(
        "未保存のカードの下書きがあります。破棄して画面を切り替えますか？",
      )
    )
      return false;
    return (
      !failed.current ||
      window.confirm("未保存の変更があります。画面を切り替えますか？")
    );
  }, [noteCard]);
  useEffect(() => {
    registerLeave?.(canLeave);
    return () => registerLeave?.(null);
  }, [registerLeave, canLeave]);
  const close = async () => {
    if (!(await canLeave())) return;
    setDraft(null);
    setSelected(null);
    setStatus("");
    origin.restore();
  };
  const persist = (next: Partial<Note>) => {
    setDraft(next);
    setStatus("保存中…");
    const capture = { ...next },
      g = ++generation.current;
    pending.current++;
    try {
      localStorage.setItem(recoveryPrefix + next.id, JSON.stringify(capture));
    } catch (e) {
      onError(
        new Error(
          "下書きの退避に失敗しました。保存完了まで画面を閉じないでください。",
        ),
      );
    }
    queue.current = queue.current.then(async () => {
      if (failed.current) {
        pending.current--;
        return;
      }
      try {
        const saved = await saveEntity(
          {
            ...capture,
            title: capture.title?.trim() || "無題のノート",
            kind: "note",
            version: version.current,
          } as any,
          version.current,
        );
        version.current = saved.version;
        if (g === generation.current) {
          try {
            localStorage.removeItem(recoveryPrefix + capture.id);
          } catch {}
          setStatus("保存済み");
        }
      } catch (e) {
        failed.current = true;
        setStatus(
          "保存に失敗しました。本文をコピーして保管し、下書きの復元候補も確認してください。",
        );
        onError(e);
      } finally {
        pending.current--;
      }
    });
  };
  const create = async (trigger?: HTMLElement) => {
    if (!(await canLeave())) return;
    if (!viewing) origin.capture(trigger);
    const next = blankNote();
    version.current = undefined;
    failed.current = false;
    draftId.current = next.id!;
    setSelected(next.id!);
    persist(next);
    showDetail();
  };
  const open = async (id: string, trigger?: HTMLElement) => {
    if (!(await canLeave())) return;
    origin.capture(trigger);
    setDraft(null);
    setSelected(id);
    setStatus("");
    showDetail();
  };
  const edit = () => {
    if (selectedNote && confirmEdit()) {
      version.current = selectedNote.version;
      draftId.current = selectedNote.id;
      failed.current = false;
      setDraft({ ...selectedNote });
      setStatus("編集時に自動保存");
      showDetail();
    }
  };
  const update = (v: Partial<Note>) => {
    if (draft) persist({ ...draft, ...v });
  };
  useEffect(() => {
    const guard = (e: BeforeUnloadEvent) => {
      if (
        failed.current ||
        pending.current > 0 ||
        noteCardLock.current ||
        (noteCard && (noteCard.question || noteCard.answer))
      ) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [noteCard]);
  async function makeCard(n: Partial<Note>) {
    if (noteCardLock.current) return;
    if (noteCard) {
      showNoteCard();
      return;
    }
    const selection = window.getSelection();
    const editor =
      detailRef.current?.querySelector<HTMLTextAreaElement>(".editor");
    const excerpt =
      editor && editor.selectionEnd > editor.selectionStart
        ? editor.value.slice(editor.selectionStart, editor.selectionEnd)
        : selection?.anchorNode &&
            selection.focusNode &&
            detailRef.current?.contains(selection.anchorNode) &&
            detailRef.current.contains(selection.focusNode)
          ? selection.toString().trim()
          : "";
    await queue.current;
    if (failed.current) {
      setStatus("ノートの保存を確認してから作成してください。");
      return;
    }
    setNoteCard({
      ...blankCard(),
      question: "",
      answer: excerpt,
      noteId: n.id,
      targetId: n.targetId || "",
      subjectId: n.subjectId || "",
      unitId: n.unitId || "",
      tags: n.tags || [],
      importance: n.importance || 3,
      source: n.source || "",
    });
    showNoteCard();
  }
  const saveNoteCard = async () => {
    if (noteCardLock.current || !noteCard) return;
    if (!noteCard.question?.trim() || !noteCard.answer?.trim()) {
      setStatus(
        "問題と解答を入力してください。1枚につき1つの論点に絞ってください。",
      );
      return;
    }
    noteCardLock.current = true;
    setNoteCardBusy(true);
    try {
      await db.transaction("rw", [db.records, db.outbox], async () => {
        const note = await db.records.get(noteCard.noteId!);
        if (!note || note.deletedAt || note.kind !== "note")
          throw new Error("元のノートが見つかりません。");
        const duplicate = asCards(
          await db.records.where("kind").equals("card").toArray(),
        ).some(
          (c) =>
            c.question.trim() === noteCard.question!.trim() &&
            c.answer.trim() === noteCard.answer!.trim(),
        );
        if (duplicate)
          throw new Error("同じ問題と解答のカードが既にあります。");
        await saveEntity(noteCard as Flashcard);
      });
      setNoteCard(null);
      setStatus("ノートに紐づくカードを作成しました");
    } catch (e) {
      onError(e);
    } finally {
      noteCardLock.current = false;
      setNoteCardBusy(false);
    }
  };
  const applyTemplate = (type: string) => {
    setTemplate(type);
    const text: Record<string, string> = {
      summary: "# 要点\n\n## 覚えること\n\n## 具体例\n",
      comparison: "| 項目 | A | B |\n|---|---|---|\n| 適用条件 | | |\n",
      formula:
        "## 計算公式\n\n$$ 結果 = 数値 \\times 係数 $$\n\n### 使用条件\n",
      exception:
        "## 原則\n\n## 例外\n\n## 適用条件\n\n## 法的根拠・出典\n\n## ひっかけ事項\n",
      free: "",
    };
    if (!draft?.body || window.confirm("テンプレートで本文を置き換えますか？"))
      update({ body: text[type] });
  };
  return (
    <div className={`stack notes-view${viewing ? " has-note" : ""}`}>
      {recoveries.length > 0 && (
        <div className="panel stack">
          <h3>未保存の下書きがあります</h3>
          <p className="muted">
            既存ノートを変更せず、別のノートとして復元できます。
          </p>
          {recoveries.map((r) => (
            <div className="row" key={r.key}>
              <span>{r.draft.title}</span>
              <button
                onClick={async () => {
                  if (
                    !window.confirm(
                      "下書きを別の新規ノートとして復元しますか？",
                    )
                  )
                    return;
                  await queue.current;
                  const copy = {
                    ...r.draft,
                    id: crypto.randomUUID(),
                    title: (r.draft.title || "ノート") + "（復元）",
                    version: undefined,
                    createdAt: undefined,
                    updatedAt: undefined,
                    deletedAt: undefined,
                  };
                  version.current = undefined;
                  failed.current = false;
                  draftId.current = copy.id;
                  setSelected(copy.id);
                  persist(copy);
                  origin.capture();
                  showDetail();
                  await queue.current;
                  if (!failed.current) {
                    localStorage.removeItem(r.key);
                    setRecoveries((list) =>
                      list.filter((x) => x.key !== r.key),
                    );
                  }
                }}
              >
                復元する
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="row notes-heading">
        <div>
          <h2>ノート</h2>
        </div>
        <button
          className="primary"
          data-focus-key="note-new"
          onClick={(e) => void create(e.currentTarget)}
        >
          <Plus size={18} />
          新規ノート
        </button>
      </div>
      <div className="panel notes-search">
        <label className="search">
          <Search size={18} />
          <input
            aria-label="ノートを検索"
            placeholder="タイトル・本文・タグを検索"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <div className="learning-layout notes-layout">
        <div className="stack notes-list" aria-label="ノート一覧">
          {notes
            .filter((n) =>
              (n.title + n.body + n.tags.join(" "))
                .toLowerCase()
                .includes(query.toLowerCase()),
            )
            .sort(
              (a, b) =>
                Number(b.bookmark) - Number(a.bookmark) ||
                b.updatedAt.localeCompare(a.updatedAt),
            )
            .map((n) => (
              <button
                key={n.id}
                data-focus-key={`note:${n.id}`}
                className={`panel note-list ${selected === n.id ? "selected" : ""}`}
                onClick={(e) => void open(n.id, e.currentTarget)}
              >
                <span className="row">
                  <strong>{n.title}</strong>
                  {n.bookmark && <Star size={16} />}
                </span>
                <span className="muted">
                  {n.body.replace(/[#*|]/g, "").slice(0, 76) || "本文なし"}
                </span>
                <small>
                  {n.tags.join(" · ")}　{n.updatedAt.slice(0, 10)}
                </small>
              </button>
            ))}
          {!notes.length && (
            <div className="panel empty">
              <BookOpen />
              <h3>ノートがありません</h3>
              <p>「新規ノート」から作成できます。</p>
            </div>
          )}
        </div>
        <div
          className="panel stack note-detail view-focus"
          ref={detailRef}
          tabIndex={-1}
          role="region"
          aria-label="選択したノート"
        >
          {viewing ? (
            <>
              <button
                className="text-button note-back"
                onClick={() => void close()}
              >
                <ChevronLeft size={18} />
                ノート一覧に戻る
              </button>
              <h2>{draft ? "ノートを編集" : selectedNote?.title}</h2>
              <div className="row">
                <span className="badge">
                  {draft ? "自動保存モード" : "ノート"}
                </span>
                <div className="row">
                  {!draft && <button onClick={edit}>編集する</button>}
                  <button
                    disabled={noteCardBusy}
                    onClick={() => void makeCard(viewing)}
                  >
                    カードにする
                  </button>
                  <button
                    className="danger"
                    disabled={noteCardBusy}
                    onClick={async () => {
                      if (!(await canLeave())) return;
                      if (
                        window.confirm("このノートをゴミ箱に移動しますか？")
                      ) {
                        await queue.current;
                        try {
                          await trashEntity(viewing.id!);
                          setSelected(null);
                          setDraft(null);
                          origin.restore();
                        } catch (e) {
                          onError(e);
                        }
                      }
                    }}
                  >
                    ゴミ箱
                  </button>
                </div>
              </div>
              {draft ? (
                <>
                  <Field title="タイトル">
                    <input
                      value={draft.title || ""}
                      onChange={(e) => update({ title: e.target.value })}
                    />
                  </Field>
                  <Classification
                    entities={entities}
                    value={draft}
                    onChange={update}
                  />
                  <div className="grid">
                    <Field title="種類">
                      <select
                        value={template}
                        onChange={(e) => applyTemplate(e.target.value)}
                      >
                        <option value="free">自由ノート</option>
                        <option value="summary">要点まとめ</option>
                        <option value="comparison">比較表</option>
                        <option value="formula">計算公式</option>
                        <option value="exception">原則・例外・ひっかけ</option>
                      </select>
                    </Field>
                    <Field title="タグ（カンマ区切り）">
                      <input
                        key={draft.id || "new-note-tags"}
                        defaultValue={(draft.tags || []).join(",")}
                        onBlur={(e) => update({ tags: tags(e.target.value) })}
                      />
                    </Field>
                    <Field title="重要度">
                      <select
                        value={draft.importance}
                        onChange={(e) =>
                          update({ importance: +e.target.value })
                        }
                      >
                        {[1, 2, 3, 4, 5].map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <Field title="本文 · Markdown / 数式対応">
                    <textarea
                      className="editor"
                      value={draft.body || ""}
                      onChange={(e) => update({ body: e.target.value })}
                    />
                  </Field>
                  <div className="grid">
                    <Field title="出典">
                      <input
                        value={draft.source || ""}
                        onChange={(e) => update({ source: e.target.value })}
                      />
                    </Field>
                    <Field title="確認日">
                      <input
                        type="date"
                        value={draft.verifiedOn || ""}
                        onChange={(e) => update({ verifiedOn: e.target.value })}
                      />
                    </Field>
                  </div>
                  <label className="row">
                    <input
                      type="checkbox"
                      checked={!!draft.bookmark}
                      onChange={(e) => update({ bookmark: e.target.checked })}
                    />
                    ブックマーク
                  </label>
                  <p className="muted" role="status">
                    {status}
                  </p>
                  <h3>プレビュー</h3>
                  <SafeMarkdown>
                    {draft.body || "本文を入力するとここに表示します。"}
                  </SafeMarkdown>
                </>
              ) : (
                <>
                  <SafeMarkdown>{selectedNote?.body || ""}</SafeMarkdown>
                  {selectedNote?.originalText && (
                    <details>
                      <summary>根拠の原文（未確認）</summary>
                      <pre className="bulk-original">
                        {String(selectedNote.originalText)}
                      </pre>
                    </details>
                  )}
                  <p className="muted">
                    出典：{selectedNote?.source || "未登録"} / 確認日：
                    {selectedNote?.verifiedOn || "未登録"}
                  </p>
                </>
              )}
              {noteCard && (
                <div
                  className="panel stack view-focus"
                  ref={noteCardRef}
                  tabIndex={-1}
                  aria-label="ノートからカードの下書き"
                >
                  <h3>カードの下書き</h3>
                  <p className="muted">
                    1枚につき1つの論点。本文を選択して開くと解答欄に入ります。保存前に内容を確認してください。
                  </p>
                  <Field title="カードの問題">
                    <textarea
                      disabled={noteCardBusy}
                      value={noteCard.question || ""}
                      onChange={(e) =>
                        setNoteCard({ ...noteCard, question: e.target.value })
                      }
                    />
                  </Field>
                  <Field title="カードの解答">
                    <textarea
                      disabled={noteCardBusy}
                      value={noteCard.answer || ""}
                      onChange={(e) =>
                        setNoteCard({ ...noteCard, answer: e.target.value })
                      }
                    />
                  </Field>
                  <div className="row">
                    <button
                      className="primary"
                      disabled={noteCardBusy}
                      onClick={() => void saveNoteCard()}
                    >
                      確認してカードを保存
                    </button>
                    <button
                      disabled={noteCardBusy}
                      onClick={() => {
                        if (
                          (!noteCard.question && !noteCard.answer) ||
                          window.confirm(
                            "カードの下書きを閉じますか？未保存の入力は残りません。",
                          )
                        )
                          setNoteCard(null);
                      }}
                    >
                      下書きを閉じる
                    </button>
                  </div>
                </div>
              )}
              <div className="row">
                {asCards(entities)
                  .filter((c) => c.noteId === viewing.id)
                  .map((c) => (
                    <span className="badge" key={c.id}>
                      関連カード：{c.question.slice(0, 30)}
                    </span>
                  ))}
              </div>
              {!draft && status && <p role="status">{status}</p>}
              <button className="secondary" onClick={() => void close()}>
                一覧に戻る
              </button>
            </>
          ) : (
            <div className="empty">
              <BookOpen />
              <p>ノートを選択して読み返す</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
const blankCard = (): Partial<Flashcard> => ({
  kind: "card",
  question: "",
  answer: "",
  explanation: "",
  targetId: "",
  subjectId: "",
  unitId: "",
  tags: [],
  importance: 3,
  source: "",
  fsrs: createEmptyCard(),
  history: [],
});
const modeLabels: Record<ReviewMode, string> = {
  due: "今日の復習",
  weak: "苦手カード",
  new: "未学習カード",
  subject: "科目別",
  important: "重要カード",
  random: "ランダム",
  cram: "試験直前",
};
function CardAssist({ entities, onError }: Props) {
  const referenceSites = useLiveQuery(
    () => db.referenceSites.toArray(),
    [],
    [],
  );
  const [text, setText] = useState(""),
    [source, setSource] = useState("");
  const [count, setCount] = useState(20),
    [prompt, setPrompt] = useState("");
  const [confirmed, setConfirmed] = useState(false),
    [raw, setRaw] = useState("");
  const [scope, setScope] = useState<CardScope>({
    targetId: "",
    subjectId: "",
    unitId: "",
  });
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [reviewed, setReviewed] = useState(false),
    [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const sourceRules = referenceInstructions(referenceSites, scope.targetId);
  useEffect(() => {
    setPrompt("");
    setConfirmed(false);
  }, [sourceRules]);
  const lock = useRef(false);
  const invalidatePrompt = () => {
    setPrompt("");
    setConfirmed(false);
    setMessage("");
  };
  const invalidateImport = () => {
    setPreview(null);
    setReviewed(false);
    setMessage("");
  };
  const action = async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      await fn();
    } catch (e) {
      onError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <section className="panel stack" aria-label="テキスト・画像からカード作成">
      <h3>テキスト・画像からカード作成</h3>
      <p className="muted">
        テキストは下に貼り付け、スクショや写真はChatGPT側に添付します。アプリが画像を自動解析・送信する機能ではありません。生成後のカードを確認して一括追加できます。有料APIは使いません。
      </p>
      <details open>
        <summary>1. ChatGPTに渡す依頼文を作る</summary>
        <div className="stack">
          <label className="field">
            元テキスト（画像を使う場合は空欄で可）
            <textarea
              rows={6}
              maxLength={50000}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                invalidatePrompt();
              }}
            />
          </label>
          <div className="grid">
            <label className="field">
              作成する最大枚数
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={100}
                step={1}
                value={count}
                onChange={(e) => {
                  setCount(+e.target.value);
                  invalidatePrompt();
                }}
              />
            </label>
            <label className="field">
              資料の出典・基準日（任意）
              <input
                maxLength={1000}
                value={source}
                onChange={(e) => {
                  setSource(e.target.value);
                  invalidatePrompt();
                }}
              />
            </label>
          </div>
          <button
            type="button"
            onClick={() => {
              try {
                setPrompt(
                  buildCardCreationPrompt(text, count, source) +
                    "\n\n" +
                    referenceInstructions(referenceSites, scope.targetId),
                );
                setConfirmed(false);
              } catch (e) {
                onError(e);
              }
            }}
          >
            カード作成の依頼文を作る
          </button>
          {prompt && (
            <>
              <label className="field">
                ChatGPTへ共有する依頼文
                <textarea rows={8} readOnly value={prompt} />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />{" "}
                共有する内容を確認しました
              </label>
              <button
                type="button"
                className="primary"
                disabled={!confirmed || busy}
                onClick={() =>
                  void action(async () => {
                    await navigator.clipboard.writeText(prompt);
                    setMessage(
                      "コピーしました。ChatGPTに貼り付け、画像を使う場合は同じメッセージに添付してください。",
                    );
                  })
                }
              >
                依頼文をコピー
              </button>
            </>
          )}
          <p className="muted">
            画像の文字や生成された解答には誤りがあり得ます。氏名や秘密情報は共有前に取り除いてください。ChatGPTの利用上限が適用されます。
          </p>
        </div>
      </details>
      <details open>
        <summary>2. 返答のJSONを確認して取り込む</summary>
        <div className="stack">
          <p className="muted">
            カードの保存先を選びます。既存カードは上書きせず、同じ内容は重複として除外します。
          </p>
          <fieldset disabled={busy}>
            <Classification
              entities={entities}
              value={scope}
              onChange={(v) => {
                setScope(v);
                invalidateImport();
              }}
            />
          </fieldset>
          <label className="field">
            生成カードのJSON
            <textarea
              rows={7}
              value={raw}
              disabled={busy}
              onChange={(e) => {
                setRaw(e.target.value);
                invalidateImport();
              }}
              placeholder={'{"cards":[{"question":"問題","answer":"解答"}]}'}
            />
          </label>
          <button
            type="button"
            disabled={!raw.trim() || busy}
            onClick={() =>
              void action(async () => {
                setPreview(null);
                setReviewed(false);
                setPreview(await previewGeneratedCards(raw, scope));
              })
            }
          >
            カードを検証・プレビュー
          </button>
          {preview && (
            <div className="stack">
              <p role="status">
                追加候補 {preview.records.length}枚 / 重複 {preview.duplicates}
                枚
              </p>
              <div style={{ maxHeight: 360, overflow: "auto" }}>
                {preview.records.map((c, i) => (
                  <article className="callout" key={c.id}>
                    <strong>
                      {i + 1}. {String(c.question)}
                    </strong>
                    <p style={{ whiteSpace: "pre-wrap" }}>{String(c.answer)}</p>
                    {!!c.explanation && (
                      <p className="muted" style={{ whiteSpace: "pre-wrap" }}>
                        {String(c.explanation)}
                      </p>
                    )}
                    <small>
                      出典：{String(c.source || "未登録")} · 重要度{" "}
                      {Number(c.importance)}
                    </small>
                  </article>
                ))}
              </div>
              <label>
                <input
                  type="checkbox"
                  checked={reviewed}
                  onChange={(e) => setReviewed(e.target.checked)}
                />{" "}
                問題と解答・保存先を確認しました
              </label>
              <button
                type="button"
                className="primary"
                disabled={!reviewed || !preview.records.length || busy}
                onClick={() =>
                  void action(async () => {
                    const result = await applyImport(preview);
                    setPreview(null);
                    setRaw("");
                    setReviewed(false);
                    setMessage(
                      `${result.added}枚のカードを追加しました（重複等 ${result.skipped}枚を除外）。`,
                    );
                  })
                }
              >
                確認したカードを追加
              </button>
            </div>
          )}
        </div>
      </details>
      {message && (
        <p role="status" className="notice">
          {message}
        </p>
      )}
    </section>
  );
}
function CardFace({
  card,
  onError,
  onGrade,
  busy = false,
  rating,
}: {
  card: Flashcard;
  onError: Props["onError"];
  onGrade?: (rating: number) => void;
  busy?: boolean;
  rating?: number;
}) {
  const [open, setOpen] = useState(false);
  const answerId = useId();
  const acknowledgement = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (rating) acknowledgement.current?.focus({ preventScroll: true });
  }, [rating]);
  return (
    <>
      <button
        type="button"
        className="card-face"
        aria-expanded={open}
        aria-controls={answerId}
        aria-label={`${open ? "解答を閉じる" : "解答を見る"}：${card.question}`}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="card-face-label">問題</span>
        <span className="card-question">{card.question}</span>
        <span className="muted">
          {open ? "タップして解答を閉じる" : "タップして解答を見る"}
        </span>
      </button>
      {open && (
        <div
          id={answerId}
          className="card-answer stack"
          role="region"
          aria-label="解答"
        >
          <span className="card-face-label">解答</span>
          <SafeMarkdown>{card.answer}</SafeMarkdown>
          {onGrade && !rating && (
            <div className="rating-grid" aria-label="復習の評価">
              {["忘れた", "難しい", "普通", "簡単"].map((label, i) => (
                <button
                  key={label}
                  disabled={busy}
                  onClick={() => onGrade(i + 1)}
                  className={i === 2 ? "primary" : ""}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <details>
            <summary>解説・出典</summary>
            {card.explanation && (
              <div className="callout">
                <SafeMarkdown>{card.explanation}</SafeMarkdown>
              </div>
            )}
            {card.source && <p className="muted">出典：{card.source}</p>}
            <SourceDetails record={card} onError={onError} />
          </details>
        </div>
      )}
      {rating && (
        <p
          className="notice view-focus"
          role="status"
          ref={acknowledgement}
          tabIndex={-1}
        >
          記録済み：{["", "忘れた", "難しい", "普通", "簡単"][rating]}
        </p>
      )}
    </>
  );
}

export function CardsView({ entities, onError, onBulk }: Props) {
  const cards = asCards(entities);
  const prefs = useLiveQuery(() => db.settings.get("preferences"));
  const allCards = useLiveQuery(
    () => db.records.where("kind").equals("card").toArray(),
    [],
    [],
  ) as Flashcard[];
  const targets = active(entities, "target");
  const subjects = active(entities, "subject").filter((s) =>
    targets.some((t) => t.id === s.targetId),
  );
  const [mode, setMode] = useState<ReviewMode>("due");
  const [exam, setExam] = useState("");
  const [subject, setSubject] = useState("");
  const [draft, setDraft] = useState<Partial<Flashcard> | null>(null);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [display, setDisplay] = useState<"list" | "slides">("list");
  const [browseIndex, setBrowseIndex] = useState(0);
  const [session, setSession] = useState<CardRun | null>(null);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [assist, setAssist] = useState(false);
  const [status, setStatus] = useState("");
  const [organizing, setOrganizing] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [assignment, setAssignment] = useState({ targetId: "", subjectId: "" });
  const [classification, setClassification] =
    useState<CardClassificationPreview | null>(null);
  const lock = useRef(false);
  const activeSession = useRef<string | null>(null);
  const savedRun = useLiveQuery(() => getStudyRun("cards"), []);
  const [batchSize, setBatchSize] = useState(0);
  const pendingRun = savedRun && !runComplete(savedRun) ? savedRun : undefined;
  useEffect(
    () => () => {
      activeSession.current = null;
    },
    [],
  );
  const scopeId = useId();
  const [editorRef, showEditor] = useActionFocus<HTMLDivElement>();
  const editorOrigin = useReturnPoint();
  const reviewOrigin = useReturnPoint();
  const reviewRef = useRef<HTMLDivElement>(null);
  const [browseRef, showBrowse] = useActionFocus<HTMLElement>();
  const classificationRef = useRef<HTMLDivElement>(null);
  const [organizeRef, showOrganizer] = useActionFocus<HTMLElement>();
  useRevealOnChange(classification, classificationRef);
  const completed = !!session && runComplete(session);
  useRevealOnChange(
    session
      ? `${session.id}:${completed ? "done" : display === "slides" ? index : "list"}`
      : null,
    reviewRef,
  );
  const closeEditor = () => {
    setDraft(null);
    editorOrigin.restore();
  };
  const closeReview = () => {
    activeSession.current = null;
    setSession(null);
    reviewOrigin.restore();
  };
  useEffect(() => {
    setSelected(new Set());
    setClassification(null);
    setBrowseIndex(0);
  }, [exam, subject, query, typeFilter]);
  useEffect(() => {
    if (exam && exam !== UNCLASSIFIED && !targets.some((t) => t.id === exam)) {
      setExam("");
      setSubject("");
    }
    if (
      subject &&
      subject !== UNCLASSIFIED &&
      !subjects.some((s) => s.id === subject && (!exam || s.targetId === exam))
    )
      setSubject("");
  }, [exam, subject, entities]);
  const filtered = scopedCards(cards, entities, exam, subject).filter(
    (c) =>
      (typeFilter === "all" || (c.cardType || "qa") === typeFilter) &&
      (c.question + c.answer + c.tags.join(" "))
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const browsePosition = Math.min(
    browseIndex,
    Math.max(0, filtered.length - 1),
  );
  const available = reviewQueue(
    filtered,
    mode,
    prefs?.dailyNewLimit ?? 20,
    subject === UNCLASSIFIED ? "" : subject,
    new Date(),
    allCards.length ? allCards : cards,
  );
  const current = session?.cards[index];
  const visibleSubjects = subjects.filter((s) => !exam || s.targetId === exam);
  const scopeTabs = [
    {
      id: "",
      label: "すべて",
      count: scopedCards(cards, entities, exam, "").length,
    },
    ...visibleSubjects.map((s) => ({
      id: s.id,
      label: exam
        ? s.title || "科目"
        : `${targets.find((t) => t.id === s.targetId)?.title} / ${s.title}`,
      count: scopedCards(cards, entities, exam, s.id).length,
    })),
    {
      id: UNCLASSIFIED,
      label: "未分類",
      count: scopedCards(cards, entities, exam, UNCLASSIFIED).length,
    },
  ];
  const subjectTitle =
    subject === UNCLASSIFIED
      ? "未分類"
      : subjects.find((s) => s.id === subject)?.title || "すべての科目";
  const layoutButtons = (
    <div
      className="card-display-switch"
      role="group"
      aria-label="復習の表示方法"
    >
      {(
        [
          ["list", "一覧表示"],
          ["slides", "1問ずつ"],
        ] as const
      ).map(([value, label]) => (
        <button
          type="button"
          key={value}
          disabled={busy}
          aria-pressed={display === value}
          className={display === value ? "primary" : "secondary"}
          onClick={() => {
            if (!session) {
              setDisplay(value);
              return;
            }
            void runAction(async () => {
              const next = await setCardDisplay(session, value);
              if (activeSession.current !== session.id) return;
              setSession(next);
              setDisplay(value);
              setIndex(next.index);
            });
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
  const runAction = async (action: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await action();
    } catch (e) {
      onError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const grade = async (card: Flashcard, rating: number) => {
    if (!session || rated(session, card.id)) return;
    await runAction(async () => {
      const next = await gradeInRun(session, card, rating);
      if (activeSession.current !== session.id) return;
      setSession(next);
      setIndex(next.index);
    });
  };
  const openRun = (next: CardRun) => {
    activeSession.current = next.id;
    setSession(next);
    setIndex(next.index);
    setDisplay(next.display);
    setExam(next.exam);
    setSubject(next.subject);
    setMode(next.mode);
  };
  const resume = (trigger: HTMLElement) => {
    reviewOrigin.capture(trigger);
    void runAction(async () => {
      if (!pendingRun) return;
      const result = await resumeCardRun(pendingRun.id);
      setStatus(resumeMessage(result.changed, result.removed));
      openRun(result.run);
    });
  };
  const save = async () => {
    if (!draft?.question?.trim() || !draft.answer?.trim()) {
      setStatus("問題と解答を入力してください");
      return;
    }
    try {
      await saveEntity(draft as any, draft.version);
      closeEditor();
      setStatus("カードを保存しました");
    } catch (e) {
      onError(e);
    }
  };
  const previewClassification = () => {
    try {
      setClassification(
        previewCardClassification(
          entities,
          [...selected],
          assignment.targetId,
          assignment.subjectId,
        ),
      );
    } catch (e) {
      onError(e);
    }
  };
  const applyClassification = async () => {
    if (lock.current || !classification) return;
    lock.current = true;
    setBusy(true);
    try {
      const count = await applyCardClassification(classification);
      setClassification(null);
      setSelected(new Set());
      setOrganizing(false);
      setStatus(`${count}枚の分類を変更しました`);
      showBrowse();
    } catch (e) {
      onError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const subjectLabel = (card: Flashcard) => {
    const scope = cardScope(card, entities);
    return `${scope.target?.title || "試験未分類"} / ${scope.subject?.title || "科目未分類"}`;
  };
  if (session)
    return (
      <div
        className="stack view-focus"
        ref={reviewRef}
        tabIndex={-1}
        aria-label="カードの復習"
      >
        <div className="row spread">
          <button onClick={closeReview}>
            <ChevronLeft size={18} />
            カード一覧
          </button>
          <span className="muted">
            {Object.keys(session.ratings).length} / {session.cards.length}{" "}
            枚を評価
          </span>
        </div>
        <p className="muted" role="status">
          {status ||
            "評価は1枚ずつ保存されます。中断しても続きから再開できます。"}
        </p>
        {session.undo && (
          <button
            disabled={busy}
            onClick={() => {
              if (
                !window.confirm(
                  "直前の評価1件を取り消し、復習予定を評価前に戻しますか？",
                )
              )
                return;
              void runAction(async () => {
                const next = await undoRunGrade(session);
                if (activeSession.current !== session.id) return;
                setSession(next);
                setIndex(next.index);
                setStatus("直前の評価を取り消しました。");
              });
            }}
          >
            直前の評価を取り消す
          </button>
        )}
        {completed ? (
          <div className="panel empty">
            <Check size={36} />
            <h2>今回の復習が終わりました</h2>
            <button className="primary" onClick={closeReview}>
              一覧に戻る
            </button>
          </div>
        ) : (
          <>
            {layoutButtons}
            <p className="muted">
              {subjectTitle} · {modeLabels[mode]}
            </p>
            {display === "slides" && (
              <p className="muted">
                {index + 1} / {session.cards.length} 枚
              </p>
            )}
            {(display === "list"
              ? session.cards
              : current
                ? [current]
                : []
            ).map((card) => (
              <article
                className="panel stack study-card"
                key={`review:${session.id}:${card.id}`}
              >
                <p className="muted">{subjectLabel(card)}</p>
                <CardFace
                  card={card}
                  onError={onError}
                  busy={busy}
                  rating={rated(session, card.id)}
                  onGrade={(rating) => void grade(card, rating)}
                />
              </article>
            ))}
          </>
        )}
      </div>
    );
  return (
    <div className="stack cards-view">
      <div className="row spread">
        <h2>暗記カード</h2>
        <button
          className="primary"
          data-focus-key="card-new"
          onClick={(e) => {
            editorOrigin.capture(e.currentTarget);
            const chosenSubject = subjects.find((s) => s.id === subject);
            setDraft({
              ...blankCard(),
              targetId:
                chosenSubject?.targetId ||
                (targets.some((t) => t.id === exam) ? exam : ""),
              subjectId: chosenSubject?.id || "",
            });
            setStatus("");
            showEditor();
          }}
        >
          <Plus size={18} />
          カード作成
        </button>
      </div>
      <Field title="試験・学習対象">
        <select
          value={exam}
          onChange={(e) => {
            setExam(e.target.value);
            setSubject("");
          }}
        >
          <option value="">すべての試験</option>
          {targets.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
          <option value={UNCLASSIFIED}>試験未分類</option>
        </select>
      </Field>
      <div className="subject-tabs" role="tablist" aria-label="科目">
        {scopeTabs.map((tab, i) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${scopeId}-tab-${i}`}
            aria-controls={`${scopeId}-panel`}
            aria-selected={subject === tab.id}
            tabIndex={subject === tab.id ? 0 : -1}
            onClick={() => setSubject(tab.id)}
            onKeyDown={(e) => {
              const step =
                e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
              if (!step && e.key !== "Home" && e.key !== "End") return;
              e.preventDefault();
              const next =
                e.key === "Home"
                  ? 0
                  : e.key === "End"
                    ? scopeTabs.length - 1
                    : (i + step + scopeTabs.length) % scopeTabs.length;
              setSubject(scopeTabs[next].id);
              (
                e.currentTarget.parentElement?.children[next] as HTMLElement
              )?.focus();
            }}
          >
            {tab.label}
            <span className="count">{tab.count}</span>
          </button>
        ))}
      </div>
      <details className="card-tools">
        <summary>検索・分類</summary>
        <div className="grid card-filters">
          <Field title="カードの種類">
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
            >
              <option value="all">すべて</option>
              <option value="qa">一問一答</option>
              <option value="formula">計算式</option>
              <option value="number">数値確認</option>
            </select>
          </Field>
          <Field title="検索">
            <input
              aria-label="カードを検索"
              placeholder="問題・解答・タグ"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </Field>
        </div>
        <button
          className="secondary"
          aria-expanded={organizing}
          onClick={() => {
            if (!organizing) showOrganizer();
            setOrganizing(!organizing);
            setClassification(null);
            setSelected(new Set());
          }}
        >
          まとめて分類
        </button>
      </details>
      {layoutButtons}
      <div
        className="card-review-controls view-focus"
        tabIndex={-1}
        aria-label="復習の設定"
      >
        <details>
          <summary>復習条件：{modeLabels[mode]}</summary>
          <Field title="出題モード">
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as ReviewMode)}
            >
              {Object.entries(modeLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <p className="muted">
            新規は全科目で1日{prefs?.dailyNewLimit ?? 20}
            枚まで。解答を見るだけでは履歴に記録されません。
          </p>
        </details>
        <Field title="1回の復習枚数">
          <select
            value={batchSize}
            onChange={(e) => setBatchSize(Number(e.target.value))}
          >
            <option value={0}>対象の全カード</option>
            <option value={5}>5枚</option>
            <option value={10}>10枚</option>
            <option value={20}>20枚</option>
          </select>
        </Field>
        <button
          className="primary"
          data-focus-key="card-review-start"
          disabled={
            busy ||
            (!pendingRun &&
              (!available.length ||
                (mode === "subject" && (!subject || subject === UNCLASSIFIED))))
          }
          onClick={(e) => {
            if (pendingRun) {
              resume(e.currentTarget);
              return;
            }
            reviewOrigin.capture(e.currentTarget);
            void runAction(async () => {
              openRun(
                await startCardRun(
                  available,
                  { display, mode, exam, subject },
                  batchSize,
                ),
              );
              setStatus("");
            });
          }}
        >
          {pendingRun ? "復習の続きから再開" : "評価を記録して復習"}
        </button>
      </div>
      {pendingRun && (
        <section className="notice stack" aria-label="中断した復習">
          <span>
            中断した復習：{Object.keys(pendingRun.ratings).length} /{" "}
            {pendingRun.cards.length}
            枚を評価済み。再開すると中断時の科目・条件に戻ります。
          </span>
          <button
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  "中断中の出題リストを終了しますか？保存済みの評価は残ります。",
                )
              )
                void runAction(async () => {
                  await endStudyRun(pendingRun);
                });
            }}
          >
            出題リストを終了
          </button>
        </section>
      )}
      <p className="muted">
        閲覧：問題をタップすると解答を表示します。評価・復習予定は変更しません。
      </p>
      <p className="muted" role="status">
        表示中 {filtered.length}枚 · 復習対象 {available.length}枚
      </p>
      {organizing && (
        <section
          className="panel stack view-focus"
          ref={organizeRef}
          tabIndex={-1}
          aria-label="カードの一括分類"
        >
          <h3>分類するカードを選択</h3>
          <p className="muted">
            カードのチェックを付けて、分類先を選んでください。本文から分類を推測しません。
          </p>
          <div className="row">
            <button
              onClick={() => {
                setSelected(new Set(filtered.map((c) => c.id)));
                setClassification(null);
              }}
            >
              絞り込み中のカードをすべて選択
            </button>
            <button
              onClick={() => {
                setSelected(new Set());
                setClassification(null);
              }}
            >
              選択を解除
            </button>
            <span>{selected.size}枚を選択</span>
          </div>
          <div className="grid">
            <Field title="分類先の試験">
              <select
                value={assignment.targetId}
                onChange={(e) => {
                  setAssignment({ targetId: e.target.value, subjectId: "" });
                  setClassification(null);
                }}
              >
                <option value="">選択してください</option>
                {targets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            </Field>
            <Field title="分類先の科目">
              <select
                value={assignment.subjectId}
                disabled={!assignment.targetId}
                onChange={(e) => {
                  setAssignment({ ...assignment, subjectId: e.target.value });
                  setClassification(null);
                }}
              >
                <option value="">選択してください</option>
                {subjects
                  .filter((s) => s.targetId === assignment.targetId)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
              </select>
            </Field>
          </div>
          <button
            disabled={!selected.size || !assignment.subjectId}
            onClick={previewClassification}
          >
            分類の変更案を確認
          </button>
          {classification && (
            <div
              className="notice stack view-focus"
              ref={classificationRef}
              tabIndex={-1}
              role="region"
              aria-label="分類変更のプレビュー"
            >
              <strong>
                {classification.cards.length}枚 → {classification.target.title}{" "}
                / {classification.subject.title}
              </strong>
              <ul>
                {classification.cards.map((c) => (
                  <li key={c.id}>
                    {c.question}：{c.from}
                    {c.clearsUnit && "（変更先に対応しない単元の紐付けを解除）"}
                  </li>
                ))}
              </ul>
              <p>問題・解答・復習履歴は保持します。</p>
              <button
                className="primary"
                disabled={busy}
                onClick={() => void applyClassification()}
              >
                この内容で分類を変更
              </button>
            </div>
          )}
        </section>
      )}
      {draft && (
        <div
          className="panel stack view-focus"
          ref={editorRef}
          tabIndex={-1}
          role="region"
          aria-label="カード編集画面"
        >
          <div className="row">
            <h3>{draft.id ? "カード編集" : "新しいカード"}</h3>
            <button onClick={closeEditor}>閉じる</button>
          </div>
          <Classification
            entities={entities}
            value={draft}
            onChange={(value) => setDraft({ ...draft, ...value })}
          />
          <Field title="問題">
            <textarea
              value={draft.question || ""}
              onChange={(e) => setDraft({ ...draft, question: e.target.value })}
            />
          </Field>
          <Field title="解答 · Markdown対応">
            <textarea
              value={draft.answer || ""}
              onChange={(e) => setDraft({ ...draft, answer: e.target.value })}
            />
          </Field>
          <Field title="補足解説">
            <textarea
              value={draft.explanation || ""}
              onChange={(e) =>
                setDraft({ ...draft, explanation: e.target.value })
              }
            />
          </Field>
          <div className="grid">
            <Field title="タグ">
              <input
                key={draft.id || "new-card-tags"}
                defaultValue={(draft.tags || []).join(",")}
                onBlur={(e) =>
                  setDraft({ ...draft, tags: tags(e.target.value) })
                }
              />
            </Field>
            <Field title="重要度">
              <select
                value={draft.importance}
                onChange={(e) =>
                  setDraft({ ...draft, importance: +e.target.value })
                }
              >
                {[1, 2, 3, 4, 5].map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </Field>
            <Field title="出典">
              <input
                value={draft.source || ""}
                onChange={(e) => setDraft({ ...draft, source: e.target.value })}
              />
            </Field>
          </div>
          <button className="primary" onClick={() => void save()}>
            カードを保存
          </button>
        </div>
      )}
      {status && (
        <p role="status" className="notice">
          {status}
        </p>
      )}
      <section
        ref={browseRef}
        tabIndex={-1}
        className="stack view-focus"
        role="tabpanel"
        id={`${scopeId}-panel`}
        aria-labelledby={`${scopeId}-tab-${scopeTabs.findIndex((t) => t.id === subject)}`}
      >
        {display === "slides" && filtered.length > 0 && (
          <div className="row spread card-slide-navigation">
            <button
              disabled={browsePosition <= 0}
              onClick={() => {
                setBrowseIndex(browsePosition - 1);
                showBrowse();
              }}
            >
              前の問題
            </button>
            <span>
              {browsePosition + 1} / {filtered.length}
            </span>
            <button
              disabled={browsePosition >= filtered.length - 1}
              onClick={() => {
                setBrowseIndex(browsePosition + 1);
                showBrowse();
              }}
            >
              次の問題
            </button>
          </div>
        )}
        {(display === "list"
          ? filtered
          : filtered.slice(browsePosition, browsePosition + 1)
        ).map((card) => (
          <article
            className="panel stack study-card"
            key={`${display}:${card.id}`}
          >
            <div className="row spread">
              <small className="muted">{subjectLabel(card)}</small>
              <span className="badge">重要度 {card.importance}</span>
            </div>
            {organizing && (
              <label className="row">
                <input
                  type="checkbox"
                  aria-label={`分類する：${card.question}`}
                  checked={selected.has(card.id)}
                  onChange={(e) => {
                    const next = new Set(selected);
                    if (e.target.checked) next.add(card.id);
                    else next.delete(card.id);
                    setSelected(next);
                    setClassification(null);
                  }}
                />
                分類する
              </label>
            )}
            <CardFace card={card} onError={onError} />
            <details>
              <summary>出典・復習履歴</summary>
              <p className="muted">
                次回 {new Date(card.fsrs.due).toLocaleString("ja-JP")} · 復習{" "}
                {card.history.length}回
              </p>
              <SourceDetails record={card} onError={onError} />
              {card.history
                .slice()
                .reverse()
                .slice(0, 30)
                .map((h, i) => (
                  <p key={i} className="muted">
                    {new Date(h.at).toLocaleString("ja-JP")} ·{" "}
                    {["", "忘れた", "難しい", "普通", "簡単"][h.rating]}
                  </p>
                ))}
              {card.history.length > 30 && (
                <small>
                  直近30回を表示。全履歴はバックアップに保存されます。
                </small>
              )}
            </details>
            <div className="row">
              <button
                data-focus-key={`card-edit:${card.id}`}
                onClick={(e) => {
                  if (confirmEdit()) {
                    editorOrigin.capture(e.currentTarget);
                    setDraft({ ...card });
                    setStatus("");
                    showEditor();
                  }
                }}
              >
                編集
              </button>
              <button
                className="danger"
                onClick={async () => {
                  if (window.confirm("カードをゴミ箱に移動しますか？"))
                    try {
                      await trashEntity(card.id);
                    } catch (e) {
                      onError(e);
                    }
                }}
              >
                ゴミ箱
              </button>
            </div>
          </article>
        ))}
        {!filtered.length && (
          <div className="panel empty">
            <Brain />
            <h3>
              {cards.length
                ? "該当するカードがありません"
                : "カードがありません"}
            </h3>
            <p>
              {cards.length
                ? "試験・科目・検索条件を変更してください。"
                : "「カード作成」または「GPTに相談」から追加できます。"}
            </p>
          </div>
        )}
      </section>
      {onBulk && (
        <button className="secondary" onClick={onBulk}>
          GPT会話からカードを取り込む
        </button>
      )}
      <button
        type="button"
        className="secondary"
        aria-expanded={assist}
        aria-controls="card-assist"
        onClick={() => setAssist(!assist)}
      >
        GPTへ渡すカード依頼文（従来形式）
      </button>
      {assist && (
        <div id="card-assist">
          <CardAssist entities={entities} onError={onError} />
        </div>
      )}
    </div>
  );
}
const blankQuestion = (): Partial<Question> => ({
  kind: "question",
  question: "",
  answer: "○",
  explanation: "",
  source: "",
  choices: ["○", "×"],
  cause: "知識不足",
  wrongCount: 0,
  targetId: "",
  subjectId: "",
  unitId: "",
});
export function PracticeView({ entities, onError }: Props) {
  const [practiceSubject, setPracticeSubject] = useState("");
  const [importantOnly, setImportantOnly] = useState(false);
  const questions = (active(entities, "question") as Question[]).filter(
      (q) =>
        (!practiceSubject || q.subjectId === practiceSubject) &&
        (!importantOnly || Number(q.importance || 3) >= 4),
    ),
    attempts = active(entities, "attempt") as Attempt[];
  const [draft, setDraft] = useState<Partial<Question> | null>(null),
    [record, setRecord] = useState({
      targetId: "",
      subjectId: "",
      unitId: "",
      total: 10,
      correct: 0,
      cause: "知識不足",
    }),
    [status, setStatus] = useState(""),
    [quiz, setQuiz] = useState<QuizRun | null>(null);
  const qi = quiz?.index || 0;
  const response = quiz?.response ?? null;
  const savedQuiz = useLiveQuery(() => getStudyRun("quiz"), []);
  const pendingQuiz =
    savedQuiz && !runComplete(savedQuiz) ? savedQuiz : undefined;
  const [quizSize, setQuizSize] = useState(0);
  const [quizBusy, setQuizBusy] = useState(false);
  const activeQuiz = useRef<string | null>(null);
  useEffect(
    () => () => {
      activeQuiz.current = null;
    },
    [],
  );
  const lock = useRef(false);
  const [editorRef, showEditor] = useActionFocus<HTMLDivElement>();
  const editorOrigin = useReturnPoint();
  const quizOrigin = useReturnPoint();
  const quizRef = useRef<HTMLDivElement>(null);
  useRevealOnChange(quiz ? qi : null, quizRef);
  const closeEditor = () => {
    setDraft(null);
    editorOrigin.restore();
  };
  const closeQuiz = () => {
    activeQuiz.current = null;
    setQuiz(null);
    quizOrigin.restore();
  };
  const total = attempts.reduce((s, a) => s + a.total, 0),
    correct = attempts.reduce((s, a) => s + a.correct, 0),
    current = quiz?.questions[qi];
  const addRecord = async () => {
    if (
      !Number.isInteger(record.total) ||
      !Number.isInteger(record.correct) ||
      record.total < 1 ||
      record.correct < 0 ||
      record.correct > record.total
    ) {
      setStatus("問題数は1以上、正解数は0〜問題数の整数で入力してください");
      return;
    }
    try {
      await saveEntity({ kind: "attempt", ...record, date: today() } as any);
      setStatus("演習結果を保存しました");
    } catch (e) {
      onError(e);
    }
  };
  const saveQuestion = async () => {
    if (
      !draft?.question?.trim() ||
      !draft.answer?.trim() ||
      (draft.choices || []).filter((c) => c.trim()).length < 2 ||
      new Set(draft.choices).size !== draft.choices?.length ||
      !(draft.choices || []).includes(draft.answer)
    ) {
      setStatus(
        "問題・解答・2つ以上の選択肢を入力し、解答を選択肢と一致させてください",
      );
      return;
    }
    try {
      await saveEntity(
        { ...draft, choices: draft.choices?.filter((c) => c.trim()) } as any,
        draft.version,
      );
      closeEditor();
      setStatus("問題を保存しました");
    } catch (e) {
      onError(e);
    }
  };
  const quizAction = async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setQuizBusy(true);
    try {
      await fn();
    } catch (e) {
      onError(e);
    } finally {
      lock.current = false;
      setQuizBusy(false);
    }
  };
  const answer = async (choice: string) => {
    if (!quiz || !current || response !== null) return;
    await quizAction(async () => {
      const next = await answerInRun(quiz, choice);
      if (activeQuiz.current === quiz.id) setQuiz(next);
    });
  };
  const toCard = async (q: Question) => {
    try {
      const existing = asCards(entities).find(
        (c) => c.question === q.question && c.answer === q.answer,
      );
      if (existing) {
        setStatus("同じ問題・解答のカードが既にあります");
        return;
      }
      await saveEntity({
        ...blankCard(),
        question: q.question,
        answer: q.answer,
        explanation: q.explanation,
        source: q.source,
        targetId: q.targetId || "",
        subjectId: q.subjectId || "",
        unitId: q.unitId || "",
        tags: ["誤答問題"],
      } as any);
      setStatus("暗記カードに変換しました");
    } catch (e) {
      onError(e);
    }
  };
  if (quiz)
    return (
      <div className="stack view-focus" ref={quizRef} tabIndex={-1}>
        <div className="row">
          <button onClick={closeQuiz}>演習一覧に戻る</button>
          <span>
            {Math.min(qi + 1, quiz.questions.length)} / {quiz.questions.length}
            問
          </span>
        </div>
        <p className="muted" role="status">
          {status ||
            "回答は1問ずつ保存されます。中断しても続きから再開できます。"}
        </p>
        {current ? (
          <div className="panel stack">
            <h2>{current.question}</h2>
            {current.choices.map((c, i) => (
              <button
                key={`${i}-${c}`}
                disabled={quizBusy || response !== null}
                onClick={() => void answer(c)}
              >
                {c}
              </button>
            ))}
            {response !== null && (
              <>
                <h3>{response === current.answer ? "正解" : "不正解"}</h3>
                <p>正解：{current.answer}</p>
                <SafeMarkdown>{current.explanation}</SafeMarkdown>
                <button
                  className="primary"
                  disabled={quizBusy}
                  onClick={() =>
                    void quizAction(async () => {
                      const next = await nextQuizQuestion(quiz);
                      if (activeQuiz.current === quiz.id) setQuiz(next);
                    })
                  }
                >
                  {qi + 1 === quiz.questions.length
                    ? "小テストを完了"
                    : "次の問題"}
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="panel empty">
            <Check />
            <h2>小テスト完了</h2>
            <button className="primary" onClick={closeQuiz}>
              結果を見る
            </button>
          </div>
        )}
      </div>
    );
  return (
    <div className="stack">
      <div className="row">
        <div>
          <h2>問題演習</h2>
        </div>
        <button
          className="primary"
          data-focus-key="question-new"
          onClick={(e) => {
            editorOrigin.capture(e.currentTarget);
            setDraft(blankQuestion());
            showEditor();
          }}
        >
          <Plus size={18} />
          問題を登録
        </button>
      </div>
      <div className="grid">
        <div className="panel stat">
          <span>解いた問題</span>
          <strong>
            {total}
            <small>問</small>
          </strong>
        </div>
        <div className="panel stat">
          <span>正答率</span>
          <strong>
            {total ? Math.round((correct / total) * 100) : "—"}
            <small>%</small>
          </strong>
        </div>
      </div>
      <div className="panel stack">
        <h3>科目別の正答率</h3>
        {active(entities, "subject").map((s) => {
          const list = attempts.filter((a) => a.subjectId === s.id),
            n = list.reduce((v, a) => v + a.total, 0),
            c = list.reduce((v, a) => v + a.correct, 0);
          return (
            <div className="row" key={s.id}>
              <span>{s.title}</span>
              <strong>
                {n ? Math.round((c / n) * 100) + "%" : "未記録"}{" "}
                <small className="muted">{n}問</small>
              </strong>
            </div>
          );
        })}
        <p className="muted">
          演習の正答率と暗記カードの復習状態は別々に記録されます。学習時間から合格率は推定しません。
        </p>
      </div>
      <div className="panel stack">
        <h3>参考書・問題集の演習記録</h3>
        <Classification
          entities={entities}
          value={record}
          onChange={(v) => setRecord({ ...record, ...v })}
        />
        <div className="grid">
          <Field title="問題数">
            <input
              type="number"
              min="1"
              value={record.total}
              onChange={(e) => setRecord({ ...record, total: +e.target.value })}
            />
          </Field>
          <Field title="正解数">
            <input
              type="number"
              min="0"
              max={record.total}
              value={record.correct}
              onChange={(e) =>
                setRecord({ ...record, correct: +e.target.value })
              }
            />
          </Field>
          <Field title="主な誤答原因">
            <select
              value={record.cause}
              onChange={(e) => setRecord({ ...record, cause: e.target.value })}
            >
              {[
                "知識不足",
                "読み違い",
                "計算ミス",
                "原則と例外の混同",
                "時間不足",
                "その他",
              ].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </Field>
        </div>
        <button className="primary" onClick={addRecord}>
          演習結果を記録
        </button>
      </div>
      {draft && (
        <div
          className="panel stack view-focus"
          ref={editorRef}
          tabIndex={-1}
          role="region"
          aria-label="問題編集画面"
        >
          <div className="row">
            <h3>{draft.id ? "問題編集" : "問題を登録"}</h3>
            <button onClick={closeEditor}>閉じる</button>
          </div>
          <Classification
            entities={entities}
            value={draft}
            onChange={(v) => setDraft({ ...draft, ...v })}
          />
          <Field title="問題文">
            <textarea
              value={draft.question || ""}
              onChange={(e) => setDraft({ ...draft, question: e.target.value })}
            />
          </Field>
          <Field title="選択肢（1行に1つ。○×問題は○と×）">
            <textarea
              value={draft.choices?.join("\n") || ""}
              onChange={(e) =>
                setDraft({ ...draft, choices: e.target.value.split("\n") })
              }
            />
          </Field>
          <Field title="正解（選択肢と同じ表記）">
            <input
              value={draft.answer || ""}
              onChange={(e) => setDraft({ ...draft, answer: e.target.value })}
            />
          </Field>
          <Field title="解説">
            <textarea
              value={draft.explanation || ""}
              onChange={(e) =>
                setDraft({ ...draft, explanation: e.target.value })
              }
            />
          </Field>
          <Field title="出典">
            <input
              value={draft.source || ""}
              onChange={(e) => setDraft({ ...draft, source: e.target.value })}
            />
          </Field>
          <Field title="誤答原因">
            <select
              value={draft.cause}
              onChange={(e) => setDraft({ ...draft, cause: e.target.value })}
            >
              {[
                "知識不足",
                "読み違い",
                "計算ミス",
                "原則と例外の混同",
                "時間不足",
                "その他",
              ].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </Field>
          <button className="primary" onClick={saveQuestion}>
            問題を保存
          </button>
        </div>
      )}
      <div className="grid">
        <label className="field">
          演習する科目
          <select
            value={practiceSubject}
            onChange={(e) => setPracticeSubject(e.target.value)}
          >
            <option value="">すべての科目</option>
            {entities
              .filter((e) => e.kind === "subject")
              .map((e) => (
                <option key={e.id} value={e.id}>
                  {e.title}
                </option>
              ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={importantOnly}
            onChange={(e) => setImportantOnly(e.target.checked)}
          />{" "}
          重要問題（重要度4・5）のみ
        </label>
      </div>
      <Field title="1回の出題数">
        <select
          value={quizSize}
          onChange={(e) => setQuizSize(Number(e.target.value))}
        >
          <option value={0}>対象の全問題</option>
          <option value={5}>5問</option>
          <option value={10}>10問</option>
          <option value={20}>20問</option>
        </select>
      </Field>
      <div className="row">
        <h3>問題一覧</h3>
        <button
          data-focus-key="quiz-start"
          disabled={quizBusy || (!pendingQuiz && !questions.length)}
          onClick={(e) => {
            quizOrigin.capture(e.currentTarget);
            void quizAction(async () => {
              let next: QuizRun;
              if (pendingQuiz) {
                const result = await resumeQuizRun(pendingQuiz.id);
                next = result.run;
                setStatus(resumeMessage(result.changed, result.removed));
              } else {
                next = await startQuizRun(questions, quizSize);
                setStatus("");
              }
              activeQuiz.current = next.id;
              setQuiz(next);
            });
          }}
        >
          {pendingQuiz ? "小テストの続きから再開" : "小テストを始める"}
        </button>
      </div>
      {pendingQuiz && (
        <section className="notice stack" aria-label="中断した小テスト">
          <span>
            中断した小テスト：
            {pendingQuiz.index + Number(pendingQuiz.response !== null)} /{" "}
            {pendingQuiz.questions.length}問を回答済み。
          </span>
          <button
            disabled={quizBusy}
            onClick={() => {
              if (
                window.confirm(
                  "中断中の小テストを終了しますか？保存済みの回答記録は残ります。",
                )
              )
                void quizAction(async () => {
                  await endStudyRun(pendingQuiz);
                });
            }}
          >
            小テストの出題リストを終了
          </button>
        </section>
      )}
      <p role="status">{status}</p>
      {questions.map((q) => (
        <div className="panel stack" key={q.id}>
          <div className="row">
            <strong>{q.question}</strong>
            <span className="badge">誤答 {q.wrongCount}回</span>
          </div>
          <p className="muted">
            {q.cause} · {q.source || "出典未登録"}
          </p>
          <SourceDetails record={q} onError={onError} />
          <div className="row">
            <button onClick={() => toCard(q)}>カードに変換</button>
            <button
              data-focus-key={`question-edit:${q.id}`}
              onClick={(e) => {
                if (confirmEdit()) {
                  editorOrigin.capture(e.currentTarget);
                  setDraft({ ...q });
                  showEditor();
                }
              }}
            >
              編集
            </button>
            <button
              className="danger"
              onClick={async () => {
                if (window.confirm("この問題をゴミ箱に移動しますか？"))
                  try {
                    await trashEntity(q.id);
                  } catch (e) {
                    onError(e);
                  }
              }}
            >
              ゴミ箱
            </button>
          </div>
        </div>
      ))}
      {!questions.length && (
        <div className="panel empty">
          <RotateCcw />
          <p>間違えた問題を保存すると、ここで小テストを作れます。</p>
        </div>
      )}
    </div>
  );
}
