import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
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
import { useActionFocus, useReturnPoint, useRevealOnChange } from "./navigation";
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
  reviewCard,
  reviewQueue,
  type ReviewMode,
  asCards,
} from "./review";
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
export function NotesView({ entities, onError, registerLeave }: Props & {
  registerLeave?: (guard: (() => Promise<boolean>) | null) => void;
}) {
  const [query, setQuery] = useState(""),
    [selected, setSelected] = useState<string | null>(null),
    [draft, setDraft] = useState<Partial<Note> | null>(null),
    [status, setStatus] = useState(""),
    [template, setTemplate] = useState("free");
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
    return !failed.current || window.confirm("未保存の変更があります。画面を切り替えますか？");
  }, []);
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
      if (failed.current || pending.current > 0) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, []);
  async function makeCard(n: Partial<Note>) {
    if (!n.body?.trim()) {
      setStatus("カードを作成するには、ノートの本文を入力してください。");
      return;
    }
    try {
      await queue.current;
      await saveEntity({
        kind: "card",
        question: n.title?.trim() || "ノートの要点は？",
        answer: n.body,
        explanation: "",
        targetId: n.targetId || "",
        subjectId: n.subjectId || "",
        unitId: n.unitId || "",
        tags: n.tags || [],
        importance: n.importance || 3,
        source: n.source || "",
        noteId: n.id,
        fsrs: createEmptyCard(),
        history: [],
      } as any);
      setStatus("ノートに紐づくカードを作成しました");
    } catch (e) {
      onError(e);
    }
  }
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
        <button className="primary" data-focus-key="note-new" onClick={(e) => void create(e.currentTarget)}>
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
                  {n.body.replace(/[#*|]/g, "").slice(0, 76) ||
                    "本文なし"}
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
        <div className="panel stack note-detail view-focus" ref={detailRef} tabIndex={-1} role="region" aria-label="選択したノート">
          {viewing ? (
            <>
              <button className="text-button note-back" onClick={() => void close()}>
                <ChevronLeft size={18} />ノート一覧に戻る
              </button>
              <h2>{draft ? "ノートを編集" : selectedNote?.title}</h2>
              <div className="row">
                <span className="badge">
                  {draft ? "自動保存モード" : "ノート"}
                </span>
                <div className="row">
                  {!draft && <button onClick={edit}>編集する</button>}
                  <button onClick={() => makeCard(viewing)}>
                    カードにする
                  </button>
                  <button
                    className="danger"
                    onClick={async () => {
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
              <button className="secondary" onClick={() => void close()}>一覧に戻る</button>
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
export function CardsView({ entities, onError, onBulk }: Props) {
  const cards = asCards(entities),
    prefs = useLiveQuery(() => db.settings.get("preferences"));
  const [mode, setMode] = useState<ReviewMode>("due"),
    [subject, setSubject] = useState(""),
    [draft, setDraft] = useState<Partial<Flashcard> | null>(null),
    [query, setQuery] = useState(""),
    [ids, setIds] = useState<string[] | null>(null),
    [index, setIndex] = useState(0),
    [reveal, setReveal] = useState(false),
    [busy, setBusy] = useState(false),
    [assist, setAssist] = useState(false),
    [typeFilter, setTypeFilter] = useState("all"),
    [status, setStatus] = useState("");
  const lock = useRef(false);
  const [editorRef, showEditor] = useActionFocus<HTMLDivElement>();
  const editorOrigin = useReturnPoint();
  const reviewOrigin = useReturnPoint();
  const reviewRef = useRef<HTMLDivElement>(null);
  useRevealOnChange(ids ? index : null, reviewRef);
  const closeEditor = () => { setDraft(null); editorOrigin.restore(); };
  const closeReview = () => { setIds(null); reviewOrigin.restore(); };
  const available = reviewQueue(
    cards.filter(
      (c) => typeFilter === "all" || (c.cardType || "qa") === typeFilter,
    ),
    mode,
    prefs?.dailyNewLimit ?? 20,
    subject,
  );
  const current = cards.find((c) => c.id === ids?.[index]);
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
  const grade = async (r: number) => {
    if (lock.current || !current) return;
    lock.current = true;
    setBusy(true);
    try {
      await reviewCard(current.id, current.version, r);
      setIndex((i) => i + 1);
      setReveal(false);
    } catch (e) {
      onError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  if (ids)
    return (
      <div className="stack view-focus" ref={reviewRef} tabIndex={-1}>
        <div className="row">
          <button onClick={closeReview}>
            <ChevronLeft size={18} />
            カード一覧
          </button>
          <span className="muted">
            {Math.min(index + 1, ids.length)} / {ids.length}枚
          </span>
        </div>
        {current ? (
          <div className="panel review-card stack">
            <span className="badge">{modeLabels[mode]}</span>
            <h2>{current.question}</h2>
            {reveal ? (
              <>
                <SafeMarkdown>{current.answer}</SafeMarkdown>
                {current.explanation && (
                  <div className="callout">
                    <SafeMarkdown>{current.explanation}</SafeMarkdown>
                  </div>
                )}
                <p className="muted">出典：{current.source || "未登録"}</p>
                <SourceDetails record={current} onError={onError} />
                <div className="rating-grid">
                  {["忘れた", "難しい", "普通", "簡単"].map((s, i) => (
                    <button
                      key={s}
                      disabled={busy}
                      onClick={() => grade(i + 1)}
                      className={i === 2 ? "primary" : ""}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <button className="primary" onClick={() => setReveal(true)}>
                解答を見る
              </button>
            )}
            <small className="muted">
              復習回数 {current.history.length} · 誤答 {current.fsrs.lapses}回
            </small>
          </div>
        ) : (
          <div className="panel empty">
            <Check size={36} />
            <h2>今回の復習が終わりました</h2>
            <p>続ける場合は、もう一度復習を始めてください。</p>
            <button className="primary" onClick={closeReview}>
              一覧に戻る
            </button>
          </div>
        )}
      </div>
    );
  return (
    <div className="stack">
      <div className="row">
        <div>
          <h2>暗記カード</h2>
        </div>
        <button
          className="primary"
          data-focus-key="card-new"
          onClick={(e) => {
            editorOrigin.capture(e.currentTarget);
            setDraft(blankCard());
            setStatus("");
            showEditor();
          }}
        >
          <Plus size={18} />
          カード作成
        </button>
      </div>
      {onBulk && (
        <button className="primary" onClick={onBulk}>
          GPT会話からカードを取り込む
        </button>
      )}
      <label className="field">
        カード種類で絞る
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
        >
          <option value="all">すべて</option>
          <option value="qa">一問一答</option>
          <option value="formula">計算式</option>
          <option value="number">数値確認</option>
        </select>
      </label>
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
      <div className="panel stack view-focus" tabIndex={-1} aria-label="復習の設定">
        <div className="row">
          <div>
            <h3>復習の設定</h3>
          </div>
          <Brain size={30} />
        </div>
        <div className="grid">
          <Field title="出題モード">
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as ReviewMode)}
            >
              {Object.entries(modeLabels).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          {mode === "subject" && (
            <Field title="科目">
              <select
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
              >
                <option value="">科目を選択</option>
                {active(entities, "subject").map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
        <div className="row">
          <span>
            <strong>{available.length}</strong>枚のカード · 新規は1日{" "}
            {prefs?.dailyNewLimit ?? 20}枚まで
          </span>
          <button
            className="primary"
            data-focus-key="card-review-start"
            disabled={!available.length}
            onClick={(e) => {
              reviewOrigin.capture(e.currentTarget);
              setIds(available.map((c) => c.id));
              setIndex(0);
              setReveal(false);
            }}
          >
            復習を始める
          </button>
        </div>
      </div>
      {draft && (
        <div className="panel stack view-focus" ref={editorRef} tabIndex={-1} role="region" aria-label="カード編集画面">
          <div className="row">
            <h3>{draft.id ? "カード編集" : "新しいカード"}</h3>
            <button onClick={closeEditor}>閉じる</button>
          </div>
          <Classification
            entities={entities}
            value={draft}
            onChange={(v) => setDraft({ ...draft, ...v })}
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
                {[1, 2, 3, 4, 5].map((v) => (
                  <option key={v}>{v}</option>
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
          <button className="primary" onClick={save}>
            カードを保存
          </button>
        </div>
      )}
      <p role="status" className="muted">
        {status}
      </p>
      <label className="search">
        <Search size={18} />
        <input
          aria-label="カードを検索"
          placeholder="問題・解答・タグを検索"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="stack">
        {cards
          .filter(
            (c) => typeFilter === "all" || (c.cardType || "qa") === typeFilter,
          )
          .filter((c) =>
            (c.question + c.answer + c.tags.join(" "))
              .toLowerCase()
              .includes(query.toLowerCase()),
          )
          .map((c) => (
            <div className="panel stack" key={c.id}>
              <div className="row">
                <strong>{c.question}</strong>
                <span className="badge">重要度 {c.importance}</span>
              </div>
              <p className="muted">
                次回 {new Date(c.fsrs.due).toLocaleString("ja-JP")} · 復習{" "}
                {c.history.length}回
              </p>
              <SourceDetails record={c} onError={onError} />
              <details>
                <summary>復習履歴（{c.history.length}回）</summary>
                {c.history
                  .slice()
                  .reverse()
                  .slice(0, 30)
                  .map((h, i) => (
                    <p key={i} className="muted">
                      {new Date(h.at).toLocaleString("ja-JP")} ·{" "}
                      {["", "忘れた", "難しい", "普通", "簡単"][h.rating]}
                    </p>
                  ))}
                {c.history.length > 30 && (
                  <small>
                    直近30回を表示。全履歴はバックアップに保存されます。
                  </small>
                )}
              </details>
              <div className="row">
                <button
                  data-focus-key={`card-edit:${c.id}`}
                  onClick={(e) => {
                    if (confirmEdit()) {
                      editorOrigin.capture(e.currentTarget);
                      setDraft({ ...c });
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
                        await trashEntity(c.id);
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
        {!cards.length && (
          <div className="panel empty">
            <Brain />
            <h3>カードがありません</h3>
            <p>「カード作成」または「GPTに相談」から追加できます。</p>
          </div>
        )}
      </div>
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
    [quiz, setQuiz] = useState<string[] | null>(null),
    [qi, setQi] = useState(0),
    [response, setResponse] = useState<string | null>(null);
  const lock = useRef(false);
  const [editorRef, showEditor] = useActionFocus<HTMLDivElement>();
  const editorOrigin = useReturnPoint();
  const quizOrigin = useReturnPoint();
  const quizRef = useRef<HTMLDivElement>(null);
  useRevealOnChange(quiz ? qi : null, quizRef);
  const closeEditor = () => { setDraft(null); editorOrigin.restore(); };
  const closeQuiz = () => { setQuiz(null); quizOrigin.restore(); };
  const total = attempts.reduce((s, a) => s + a.total, 0),
    correct = attempts.reduce((s, a) => s + a.correct, 0),
    current = questions.find((q) => q.id === quiz?.[qi]);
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
  const answer = async (choice: string) => {
    if (!current || response !== null || lock.current) return;
    lock.current = true;
    try {
      await db.transaction("rw", [db.records, db.outbox], async () => {
        const q = (await db.records.get(current.id)) as Question;
        if (q.version !== current.version || q.deletedAt)
          throw new Error("問題が更新されました。再度開いてください。");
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
        } as any);
        if (choice !== q.answer)
          await saveEntity({ ...q, wrongCount: q.wrongCount + 1 }, q.version);
      });
      setResponse(choice);
    } catch (e) {
      onError(e);
    } finally {
      lock.current = false;
    }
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
            {Math.min(qi + 1, quiz.length)} / {quiz.length}問
          </span>
        </div>
        {current ? (
          <div className="panel stack">
            <h2>{current.question}</h2>
            {current.choices.map((c, i) => (
              <button
                key={`${i}-${c}`}
                disabled={response !== null}
                onClick={() => answer(c)}
              >
                {c}
              </button>
            ))}
            {response !== null && (
              <>
                <h3>
                  {response === current.answer
                    ? "正解"
                    : "不正解"}
                </h3>
                <p>正解：{current.answer}</p>
                <SafeMarkdown>{current.explanation}</SafeMarkdown>
                <button
                  className="primary"
                  onClick={() => {
                    setQi((i) => i + 1);
                    setResponse(null);
                  }}
                >
                  {qi + 1 === quiz.length ? "小テストを完了" : "次の問題"}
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
        <button className="primary" data-focus-key="question-new" onClick={(e) => { editorOrigin.capture(e.currentTarget); setDraft(blankQuestion()); showEditor(); }}>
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
        <div className="panel stack view-focus" ref={editorRef} tabIndex={-1} role="region" aria-label="問題編集画面">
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
      <div className="row">
        <h3>問題一覧</h3>
        <button
          data-focus-key="quiz-start"
          disabled={!questions.length}
          onClick={(e) => {
            quizOrigin.capture(e.currentTarget);
            setQuiz(questions.map((q) => q.id));
            setQi(0);
            setResponse(null);
          }}
        >
          小テストを始める
        </button>
      </div>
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
