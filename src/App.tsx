import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  BookOpen,
  Home,
  Timer,
  CalendarDays,
  Layers,
  Settings,
  Plus,
  Play,
  Pause,
  Square,
  BarChart3,
  Check,
  GraduationCap,
  ArrowUpRight,
  ShieldCheck,
  ChevronRight,
  Trash2,
  Pencil,
  Download,
  WifiOff,
} from "lucide-react";
import {
  db,
  saveEntity,
  trashEntity,
  getPreferences,
  setPreferences,
} from "./db";
import {
  startTimer,
  pauseTimer,
  resumeTimer,
  finishTimer,
  cancelTimer,
  elapsedMs,
  splitByDay,
} from "./timer";
import { generatePlan, applyPlan, type PlanPreview } from "./planner";
import { NotesView, CardsView, PracticeView } from "./Learning";
import { SettingsView } from "./Settings";
import { ChatGPTPanel } from "./ChatGPTPanel";
import { BulkStudio } from "./BulkStudio";
import { ConversationTransfer } from "./ConversationTransferView";
import { ReferenceManager } from "./ReferenceManager";
import { installReconnectSync } from "./sync";
import {
  defaultPreferences,
  today,
  localDate,
  type Entity,
  type Target,
  type Subject,
  type Unit,
  type Session,
  type Task,
  type Preferences,
  type TimerState,
  type Flashcard,
} from "./models";
import { sessionsToCSV } from "./exchange";
import { getStudyRun, runComplete } from "./studyRuns";
import { reviewQueue, asCards } from "./review";
import { StudyHistory } from "./StudyHistory";
import { StudyTimePanel, studyColor } from "./StudyTimeChart";
import { useActionFocus, useReturnPoint, useRevealOnChange } from "./navigation";
const fmt = (m: number) => {
  const n = Math.round(m);
  return n >= 60 ? `${Math.floor(n / 60)}時間${n % 60}分` : `${n}分`;
};
const titleOf = (es: Entity[], id?: string) =>
  es.find((e) => e.id === id)?.title || "未分類";
type TimerScope = Pick<TimerState, "targetId" | "subjectId" | "unitId">;

const run = (fn: () => Promise<unknown>, err: (e: unknown) => void) =>
  void fn().catch(err);
function Button({
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...props}>{children}</button>;
}
export function Scope({
  entities,
  value,
  onChange,
  required = false,
}: {
  entities: Entity[];
  value: { targetId?: string; subjectId?: string; unitId?: string };
  onChange: (v: {
    targetId: string;
    subjectId: string;
    unitId: string;
  }) => void;
  required?: boolean;
}) {
  return (
    <div className="scope grid three">
      <label className="field">
        学習対象
        <select
          required={required}
          value={value.targetId || ""}
          onChange={(e) =>
            onChange({ targetId: e.target.value, subjectId: "", unitId: "" })
          }
        >
          <option value="">選択してください</option>
          {entities
            .filter((e) => e.kind === "target")
            .map((e) => (
              <option key={e.id} value={e.id}>
                {e.title}
              </option>
            ))}
        </select>
      </label>
      <label className="field">
        科目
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
          <option value="">指定なし</option>
          {entities
            .filter(
              (e) => e.kind === "subject" && e.targetId === value.targetId,
            )
            .map((e) => (
              <option key={e.id} value={e.id}>
                {e.title}
              </option>
            ))}
        </select>
      </label>
      <label className="field">
        単元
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
          <option value="">指定なし</option>
          {entities
            .filter(
              (e) =>
                e.kind === "unit" &&
                e.subjectId === value.subjectId &&
                value.subjectId,
            )
            .map((e) => (
              <option key={e.id} value={e.id}>
                {e.title}
              </option>
            ))}
        </select>
      </label>
    </div>
  );
}
export default function App() {
  const entities = useLiveQuery(() => db.records.toArray(), []) || [];
  const active = entities.filter((e) => !e.deletedAt);
  const prefs = useLiveQuery(() => getPreferences(), []) || defaultPreferences;
  const timer = useLiveQuery(() => db.timers.get("active"), []);
  const [page, setPageState] = useState("ホーム"),
    [settings, setSettings] = useState(false),
    [error, setError] = useState(""),
    [online, setOnline] = useState(navigator.onLine);
  const [timerScope, setTimerScope] = useState<TimerScope>();
  const [pageRef, showPage] = useActionFocus<HTMLElement>();
  const settingsOrigin = useReturnPoint();
  const leaveGuard = useRef<(() => Promise<boolean>) | null>(null);
  const navigating = useRef(false);
  const registerLeave = useCallback((guard: (() => Promise<boolean>) | null) => {
    leaveGuard.current = guard;
  }, []);
  const setPage = async (next: string, scope?: TimerScope) => {
    if (navigating.current) return;
    navigating.current = true;
    try {
      if (next !== page && leaveGuard.current && !(await leaveGuard.current())) return;
      setTimerScope(scope);
      setPageState(next);
      setSettings(false);
      showPage();
    } finally {
      navigating.current = false;
    }
  };
  const closeSettings = () => {
    setSettings(false);
    settingsOrigin.restore();
  };
  const onError = (e: unknown) =>
    setError(e instanceof Error ? e.message : String(e));
  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme;
  }, [prefs.theme]);
  useEffect(() => {
    const f = () => setOnline(navigator.onLine);
    addEventListener("online", f);
    addEventListener("offline", f);
    const stop = installReconnectSync();
    return () => {
      removeEventListener("online", f);
      removeEventListener("offline", f);
      if (typeof stop === "function") stop();
    };
  }, []);
  const menu = [
    ["ホーム", Home],
    ["計測", Timer],
    ["計画", CalendarDays],
    ["ノート", BookOpen],
    ["暗記", Layers],
  ] as const;
  return (
    <div className="app">
      <aside className="sidebar">
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            setPage("ホーム");
          }}
        >
          <span className="brand-icon">
            <BookOpen size={22} />
          </span>
          <span>Study Desk</span>
        </a>
        <nav>
          {menu.map(([name, Icon]) => (
            <button
              key={name}
              className={
                page === name && !settings ? "nav-item selected" : "nav-item"
              }
              onClick={() => {
                setPage(name);
              }}
            >
              <Icon size={20} />
              {name}
              {name === "計測" && timer && <span className="running-dot" />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <ShieldCheck size={18} />
          <span>
            端末内に保存<small>オフライン対応</small>
          </span>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <span className="breadcrumb">
            学習スペース <ChevronRight size={14} />{" "}
            {settings ? "設定" : page}
          </span>
          <div className="row">
            <span className="local-label">
              {online ? (
                <>
                  <span className="dot" />
                  端末内で保存
                </>
              ) : (
                <>
                  <WifiOff size={14} />
                  オフライン
                </>
              )}
            </span>
            <button
              className="icon-button"
              aria-label="設定"
              onClick={(e) => {
                if (settings) closeSettings();
                else {
                  settingsOrigin.capture(e.currentTarget);
                  setSettings(true);
                  showPage();
                }
              }}
            >
              <Settings size={20} />
            </button>
            <span className="avatar" aria-hidden="true"><BookOpen size={17} /></span>
          </div>
        </header>
        <main className="view-focus" ref={pageRef} tabIndex={-1}>
          {error && (
            <div className="error app-error" role="alert">
              {error}
              <button onClick={() => setError("")}>閉じる</button>
            </div>
          )}
          {settings && (
            <SettingsView
              entities={entities}
              onError={onError}
              onClose={closeSettings}
            />
          )}
          <div className="page-content" hidden={settings}>
          {page === "ホーム" ? (
            <Dashboard
              entities={active}
              onPage={setPage}
              onTaskTimer={(task) => {
                const target = active.find(
                  (entity) => entity.kind === "target" && entity.id === task.targetId,
                );
                const subject = active.find(
                  (entity) => entity.kind === "subject" && entity.id === task.subjectId && entity.targetId === target?.id,
                );
                void setPage("計測", timer ? undefined : {
                  targetId: target?.id || "",
                  subjectId: target && subject ? subject.id : "",
                  unitId: "",
                });
              }}
              prefs={prefs}
              timer={timer}
              cardsForLimit={entities.filter(e => e.kind === "card") as Flashcard[]}
              onError={onError}
            />
          ) : page === "計測" ? (
            <TimerView
              entities={active}
              timer={timer}
              initialScope={timerScope}
              prefs={prefs}
              onError={onError}
            />
          ) : page === "計画" ? (
            <PlanView entities={active} prefs={prefs} onError={onError} />
          ) : page === "ノート" ? (
            <NotesView entities={active} onError={onError} registerLeave={registerLeave} />
          ) : page === "問題演習" ? (
            <PracticeView entities={active} onError={onError} />
          ) : page === "GPTに相談" ? (
            <div className="stack">
              <h1>GPTに相談</h1>
              <ConversationTransfer entities={entities} onError={onError} />
              <details>
                <summary>アプリ内の学習データを選んで相談する</summary>
                <ChatGPTPanel entities={entities} onError={onError} />
              </details>
              <div className="row">
                <button onClick={() => setPage("カード一括作成")}>整形済みカードを一括登録</button>
                <button onClick={() => setPage("問題取り込み")}>科目別・重要問題を取り込む</button>
                <button onClick={() => setPage("参照サイト")}>参照サイトを管理</button>
              </div>
            </div>
          ) : page === "カード一括作成" || page === "問題取り込み" ? (
            <div className="stack">
              <button className="primary" onClick={() => setPage("GPTに相談")}>
                GPT会話から問題・ノートを取り込む
              </button>
              <BulkStudio
                key={page}
                entities={active}
                onError={onError}
                initialKind={page === "問題取り込み" ? "question" : "card"}
              />
            </div>
          ) : page === "参照サイト" ? (
            <ReferenceManager entities={active} onError={onError} />
          ) : (
            <CardsView
              entities={active}
              onError={onError}
              onBulk={() => setPage("GPTに相談")}
            />
          )}
          </div>
        </main>
        <footer className="footer">
          <BookOpen size={14} /> Study Desk{" "}
        </footer>
      </div>
      <nav className="mobile-nav">
        {menu.map(([name, Icon]) => (
          <button
            key={name}
            className={page === name && !settings ? "selected" : ""}
            onClick={() => {
              setPage(name);
            }}
          >
            <Icon size={21} />
            <span>{name}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
function Dashboard({
  entities,
  prefs,
  onPage,
  onTaskTimer,
  onError,
  timer,
  cardsForLimit,
}: {
  entities: Entity[];
  prefs: Preferences;
  timer?: TimerState;
  cardsForLimit: Flashcard[];
  onPage: (s: string) => void;
  onTaskTimer: (task: Task) => void;
  onError: (e: unknown) => void;
}) {
  const pendingCards = useLiveQuery(() => getStudyRun("cards"), []);
  const pendingQuiz = useLiveQuery(() => getStudyRun("quiz"), []);
  const [tab, setTab] = useState("概要");
  const [period, setPeriod] = useState<"7" | "30" | "month">("7");
  const [month, setMonth] = useState(today().slice(0, 7));
  const [chartRef, showChart] = useActionFocus<HTMLElement>();
  const [tabRef, showTab] = useActionFocus<HTMLDivElement>();
  const sessions = entities.filter((e) => e.kind === "session") as Session[];
  const now = new Date();
  const todayDate = localDate(now);
  const week = new Date(now);
  week.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  const weekStart = localDate(week);
  const nextWeek = new Date(week);
  nextWeek.setDate(week.getDate() + 7);
  const weekEnd = localDate(nextWeek);
  const monthStart = todayDate.slice(0, 7);
  const days: Record<string, number> = {};
  const weekly = new Map<string, {
    subjectId: string; targetId: string; planned: number; actual: number; pending: number;
  }>();
  const weeklyRow = (targetId: string, subjectId: string) => {
    const key = JSON.stringify([targetId, subjectId]);
    const existing = weekly.get(key);
    if (existing) return existing;
    const row = { targetId, subjectId, planned: 0, actual: 0, pending: 0 };
    weekly.set(key, row);
    return row;
  };
  for (const session of sessions) {
    for (const [date, minutes] of Object.entries(splitByDay(session.segments))) {
      days[date] = (days[date] || 0) + minutes;
      if (date >= weekStart && date < weekEnd) {
        weeklyRow(session.targetId, session.subjectId).actual += minutes;
      }
    }
  }
  const allTasks = entities.filter((entity) => entity.kind === "task") as Task[];
  for (const task of allTasks) {
    if (task.date < weekStart || task.date >= weekEnd) continue;
    const row = weeklyRow(task.targetId, task.subjectId);
    row.planned += task.minutes;
    if (!task.completed) row.pending++;
  }
  const total = sessions.reduce((n, s) => n + s.minutes, 0),
    weekTotal = Object.entries(days)
      .filter(([d]) => d >= weekStart && d < weekEnd)
      .reduce((n, [, m]) => n + m, 0),
    monthTotal = Object.entries(days)
      .filter(([d]) => d.startsWith(monthStart))
      .reduce((n, [, m]) => n + m, 0);
  const targets = entities.filter((e) => e.kind === "target") as Target[],
    tasks = allTasks.filter((task) => task.date === todayDate),
    due = reviewQueue(asCards(entities), "due", prefs.dailyNewLimit, "", new Date(), cardsForLimit).length;
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>ホーム</h1>
          <p className="muted">
            {new Intl.DateTimeFormat("ja-JP", {
              month: "long",
              day: "numeric",
              weekday: "long",
            }).format(now)}
          </p>
        </div>
      </div>
      <section className="home-actions" aria-label="学習を始める">
        <button className="primary" onClick={() => onPage("計測")}>
          <Play size={18} />{timer ? "計測に戻る" : "タイマーを開く"}
        </button>
        <button onClick={() => onPage("暗記")}>
          <Layers size={18} />{pendingCards && !runComplete(pendingCards) ? "復習の続き" : `カードの復習 ${due}枚`}
        </button>
        <button onClick={() => onPage("問題演習")}>
          <Check size={18} />{pendingQuiz && !runComplete(pendingQuiz) ? "小テストの続き" : "問題演習"}
        </button>
        <button onClick={() => onPage("ノート")}><BookOpen size={18} />ノートを開く</button>
      </section>
      <section className="consultation-entry consultation-compact" aria-label="学習サポート">
        <button className="secondary" onClick={() => onPage("GPTに相談")}>GPTに相談・取り込む<ArrowUpRight size={17} /></button>
      </section>
      <div className="tabs">
        <button
          className={tab === "概要" ? "active" : ""}
          onClick={() => { setTab("概要"); showTab(); }}
        >
          概要
        </button>
        <button
          className={tab === "分析・演習" ? "active" : ""}
          onClick={() => { setTab("分析・演習"); showTab(); }}
        >
          <BarChart3 size={16} />
          分析・演習
        </button>
      </div>
      <div ref={tabRef} tabIndex={-1} className="view-focus">
      {tab === "分析・演習" ? (
        <PracticeView entities={entities} onError={onError} />
      ) : (
        <>
          <div className="metrics">
            {[
              ["今日の学習", days[today()] || 0, "本日の合計", Timer],
              ["今週の学習", weekTotal, "月曜日からの合計", CalendarDays],
              ["今月の学習", monthTotal, "月初からの合計", BarChart3],
              ["累計学習時間", total, "すべての学習記録", GraduationCap],
            ].map(([label, value, caption, Icon]) => {
              const I = Icon as typeof Timer;
              return (
                <section className={I === BarChart3 ? "metric month-metric" : "metric"} key={String(label)}>
                  <div className="metric-label">
                    {String(label)}
                    <I size={18} />
                  </div>
                  <strong>
                    {Math.floor(Math.round(Number(value)) / 60)}
                    <small>時間</small>
                    {Math.round(Number(value)) % 60}
                    <small>分</small>
                  </strong>
                  {I === BarChart3 ? (
                    <button className="text-button" onClick={() => {
                      setMonth(today().slice(0, 7));
                      setPeriod("month");
                      showChart();
                    }}>月別を見る <ChevronRight size={16} /></button>
                  ) : <span className="muted">{String(caption)}</span>}
                </section>
              );
            })}
          </div>
          <div className="dashboard-grid">
            <section className="panel chart-panel view-focus" tabIndex={-1} ref={chartRef}>
              <StudyTimePanel sessions={sessions} entities={entities} period={period}
                onPeriod={setPeriod} month={month} onMonth={setMonth} />
            </section>
            <section className="panel target-panel">
              <div className="section-heading">
                <h2>学習中の目標</h2>
                <button
                  className="icon-button"
                  aria-label="学習対象を追加"
                  onClick={() => onPage("計画")}
                >
                  <Plus size={19} />
                </button>
              </div>
              {targets.length ? (
                targets.map((t) => {
                  const studied = sessions
                      .filter((s) => s.targetId === t.id)
                      .reduce((n, s) => n + s.minutes, 0),
                    rate = t.goalMinutes
                      ? Math.min(100, (studied / t.goalMinutes) * 100)
                      : 0;
                  const remaining = t.examDate
                    ? Math.ceil(
                        (new Date(t.examDate + "T00:00:00").getTime() -
                          new Date(today() + "T00:00:00").getTime()) /
                          86400000,
                      )
                    : null;
                  return (
                    <div className="target-card" key={t.id}>
                      <div className="row spread">
                        <span className="target-symbol">
                          <GraduationCap size={20} />
                        </span>
                        <span className="badge">
                          {remaining === null
                            ? "日程未設定"
                            : remaining < 0
                              ? "試験日経過"
                              : `あと ${remaining} 日`}
                        </span>
                      </div>
                      <h3>{t.title}</h3>
                      <div className="row spread muted">
                        <span>{t.examDate || "試験日未設定"}</span>
                        <span>{Math.round(rate)}%</span>
                      </div>
                      <progress value={rate} max="100" />
                      <small className="muted">
                        {fmt(studied)} / 目標 {fmt(t.goalMinutes)}
                      </small>
                    </div>
                  );
                })
              ) : (
                <div className="empty compact">
                  <GraduationCap size={34} />
                  <h3>学習対象がありません</h3>
                  <p>
                    資格・試験・科目を登録してください。
                  </p>
                  <button className="secondary" onClick={() => onPage("計画")}>
                    <Plus size={16} />
                    学習対象を登録
                  </button>
                </div>
              )}
            </section>
            <section className="panel">
              <div className="section-heading">
                <div>
                  <h2>
                    今日の学習タスク{" "}
                    <span className="count">{tasks.length}</span>
                  </h2>
                </div>
                <button className="text-button" onClick={() => onPage("計画")}>
                  計画を見る
                  <ChevronRight size={16} />
                </button>
              </div>
              {tasks.length ? (
                tasks.map((t) => (
                  <div className="task-row dashboard-task" key={t.id}>
                    <label>
                    <input
                      type="checkbox"
                      checked={t.completed}
                      onChange={() => {
                        if (confirm("タスクの完了状態を変更しますか？"))
                          run(
                            () =>
                              saveEntity(
                                { ...t, completed: !t.completed },
                                t.version,
                              ),
                            onError,
                          );
                      }}
                    />
                    <span className={t.completed ? "completed" : ""}>
                      {titleOf(entities, t.subjectId)}
                      <small className="muted">
                        {t.review ? "復習" : "学習"} ·{" "}
                        {titleOf(entities, t.targetId)}
                      </small>
                    </span>
                    </label>
                    <span className="badge">{fmt(t.minutes)}</span>
                    {!t.completed && <button className="secondary" onClick={() => onTaskTimer(t)}>
                      {timer ? "計測に戻る" : "このタスクで計測"}
                    </button>}
                  </div>
                ))
              ) : (
                <div className="empty horizontal">
                  <CalendarDays size={30} />
                  <div>
                    <h3>今日は、まだタスクがありません</h3>
                    <p>
                      試験日と学習可能時間から、無理のない計画を作成できます。
                    </p>
                  </div>
                  <button className="secondary" onClick={() => onPage("計画")}>
                    計画を作る
                  </button>
                </div>
              )}
            </section>
            <section className="review-banner">
              <span className="review-icon">
                <Layers size={26} />
              </span>
              <div>
                <h2>カードの復習</h2>
                <p>
                  今日の復習カード <strong>{due}</strong> 枚
                </p>
              </div>
              <button onClick={() => onPage("暗記")} className="secondary">
                復習する
                <ChevronRight size={16} />
              </button>
            </section>
          </div>
          <section className="panel weekly-study">
            <div className="section-heading">
              <h2>今週の計画と実績</h2>
              <button className="text-button" onClick={() => onPage("計画")}>
                計画を見る <ChevronRight size={16} />
              </button>
            </div>
            {weekly.size ? (
              <div className="weekly-study-scroll">
                <table>
                  <thead><tr>
                    <th scope="col">科目</th><th scope="col">計画</th>
                    <th scope="col">実績</th><th scope="col">実績−計画</th>
                    <th scope="col">未完了</th>
                  </tr></thead>
                  <tbody>{[...weekly.values()].map(({ subjectId, targetId, planned, actual, pending }) => {
                    const difference = Math.round(actual) - Math.round(planned);
                    return (
                      <tr key={JSON.stringify([targetId, subjectId])}>
                        <th scope="row">{titleOf(entities, subjectId)}
                          {targetId && <small className="muted">{titleOf(entities, targetId)}</small>}
                        </th>
                        <td>{fmt(planned)}</td><td>{fmt(actual)}</td>
                        <td>{difference > 0 ? "+" : difference < 0 ? "−" : ""}{fmt(Math.abs(difference))}</td>
                        <td>{pending}件</td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              </div>
            ) : <p className="muted">今週の計画・学習記録はまだありません。</p>}
          </section>
          <section className="panel distribution">
            <div className="section-heading">
              <h2>科目別の学習時間</h2>
              <span className="muted">時間と習熟度は別の指標です</span>
            </div>
            {sessions.length ? (
              Array.from(new Set(sessions.map((s) => s.subjectId))).map(
                (id) => {
                  const m = sessions
                    .filter((s) => s.subjectId === id)
                    .reduce((n, s) => n + s.minutes, 0);
                  return (
                    <div className="distribution-row" key={id}>
                      <span>{titleOf(entities, id)}</span>
                      <progress style={{ "--subject-color": studyColor(id) } as CSSProperties} value={m} max={total || 1} />
                      <strong>{fmt(m)}</strong>
                    </div>
                  );
                },
              )
            ) : (
              <p className="muted">
                学習を記録すると、ここに科目ごとの配分が表示されます。
              </p>
            )}
          </section>
        </>
      )}
      </div>
    </>
  );
}
function TimerView({
  entities,
  timer,
  initialScope,
  prefs,
  onError,
}: {
  entities: Entity[];
  timer?: TimerState;
  initialScope?: TimerScope;
  prefs: Preferences;
  onError: (e: unknown) => void;
}) {
  const [config, setConfig] = useState<Partial<TimerState>>({
    targetId: "",
    subjectId: "",
    unitId: "",
    method: "テキスト",
    mode: "stopwatch",
    durationMinutes: 25,
    focusMinutes: 25,
    breakMinutes: 5,
    ...prefs.lastTimer,
    ...initialScope,
  });
  const manualForm = useRef<HTMLFormElement>(null);
  const manualLock = useRef(false);
  const timerLock = useRef(false);
  const [timerBusy, setTimerBusy] = useState(false);
  const [timerMessage, setTimerMessage] = useState("");
  const timerAction = async (action: () => Promise<unknown>) => {
    if (timerLock.current) return;
    timerLock.current = true;
    setTimerBusy(true);
    setTimerMessage("");
    try {
      await action();
    } catch (error) {
      onError(error);
    } finally {
      timerLock.current = false;
      setTimerBusy(false);
    }
  };
  const [manualSaving, setManualSaving] = useState(false);
  const [tick, setTick] = useState(Date.now()),
    [editing, setEditing] = useState<Session | null>(null),
    [manual, setManual] = useState(false),
    [date, setDate] = useState(today() + "T12:00"),
    [minutes, setMinutes] = useState(30),
    [memo, setMemo] = useState(""),
    [filter, setFilter] = useState("");
  useEffect(() => {
    const id = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (manual) {
      manualForm.current?.focus({ preventScroll: true });
      manualForm.current?.scrollIntoView({ block: "start" });
    }
  }, [manual, editing]);
  const elapsed = timer ? elapsedMs(timer, tick) / 1000 : 0,
    limit =
      (timer?.mode === "pomodoro"
        ? timer.phase === "break"
          ? timer.breakMinutes
          : timer.focusMinutes
        : timer?.durationMinutes || 25) * 60,
    display =
      timer?.mode === "stopwatch" ? elapsed : Math.max(0, limit - elapsed),
    seconds = Math.floor(
      timer
        ? display
        : config.mode === "stopwatch"
          ? 0
          : (config.durationMinutes || 25) * 60,
    );
  const finish = async () => {
    if (!timer) return;
    const long = elapsed > 4 * 3600;
    if (
      !confirm(
        long
          ? "4時間以上の計測です。停止忘れがないか確認してください。この時間を保存しますか？"
          : "計測を終了して保存しますか？",
      )
    )
      return;
    await finishTimer(timer.token);
  };
  const submitManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (manualLock.current) return;
    manualLock.current = true;
    setManualSaving(true);
    try {
      if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 1440)
        throw new Error("学習時間は1〜1440分で入力してください");
      if (editing && !confirm("この学習記録の内容を更新しますか？")) return;
      const start = new Date(date).getTime();
      if (!Number.isFinite(start)) throw new Error("日時を確認してください");
      const originalStart = editing?.segments[0]?.start;
      const sameTime =
        editing &&
        Math.floor(start / 60000) ===
          Math.floor((originalStart || 0) / 60000) &&
        minutes === editing.minutes;
      if (
        editing &&
        !sameTime &&
        !confirm(
          "開始日時・時間の変更により、一時停止を含む区間を連続した学習時間に置き換えます。反映しますか？",
        )
      )
        return;
      await saveEntity(
        {
          ...editing,
          kind: "session",
          targetId: config.targetId || "",
          subjectId: config.subjectId || "",
          unitId: config.unitId || "",
          method: config.method || "テキスト",
          segments: sameTime
            ? editing.segments
            : [{ start, end: start + minutes * 60000 }],
          minutes,
          memo,
        },
        editing?.version,
      );
      setManual(false);
      setEditing(null);
    } finally {
      manualLock.current = false;
      setManualSaving(false);
    }
  };
  const sessions = useMemo(
    () =>
      (
        entities.filter(
          (entity) => entity.kind === "session" && !entity.deletedAt,
        ) as Session[]
      )
        .filter((session) => !filter || session.targetId === filter)
        .sort(
          (left, right) =>
            (right.segments[0]?.start || 0) - (left.segments[0]?.start || 0),
        ),
    [entities, filter],
  );
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>学習タイマー</h1>
        </div>
        <button
          className="secondary"
          type="button"
          aria-expanded={manual}
          aria-controls="manual-entry"
          disabled={manualSaving}
          onClick={() => {
            setManual(!manual);
            setEditing(null);
            setDate(today() + "T12:00");
            setMinutes(30);
            setMemo("");
          }}
        >
          <Plus size={17} />
          手動で記録
        </button>
      </div>
      {manual && (
        <form
          className="panel stack"
          id="manual-entry"
          style={{ scrollMarginTop: 96 }}
          aria-labelledby="manual-entry-title"
          ref={manualForm}
          tabIndex={-1}
          onSubmit={(e) => run(() => submitManual(e), onError)}
        >
          <h2 id="manual-entry-title">
            {editing ? "学習記録の編集" : "学習時間を追加"}
          </h2>
          <Scope
            entities={entities}
            value={config}
            required
            onChange={(v) => setConfig({ ...config, ...v })}
          />
          <div className="grid">
            <label className="field">
              開始日時
              <input
                type="datetime-local"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
            <label className="field">
              学習時間（分）
              <input
                type="number"
                required
                min="0"
                step="any"
                max="1440"
                value={minutes}
                onChange={(e) => setMinutes(+e.target.value)}
              />
            </label>
          </div>
          <label className="field">
            メモ
            <input value={memo} onChange={(e) => setMemo(e.target.value)} />
          </label>
          <div className="row">
            <button className="primary" disabled={manualSaving}>
              {manualSaving ? "保存中…" : "保存"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={manualSaving}
              onClick={() => {
                setManual(false);
                setEditing(null);
              }}
            >
              キャンセル
            </button>
          </div>
        </form>
      )}
      {timerMessage && (
        <p className="notice" role="status">
          {timerMessage}
        </p>
      )}
      <section className="panel timer-panel">
        <div className="tabs">
          {(["stopwatch", "countdown", "pomodoro"] as const).map((m, i) => (
            <button
              key={m}
              disabled={!!timer}
              className={config.mode === m ? "active" : ""}
              onClick={() => setConfig({ ...config, mode: m })}
            >
              {["ストップウォッチ", "カウントダウン", "ポモドーロ"][i]}
            </button>
          ))}
        </div>
        <div className="timer-display" aria-live="off">
          {String(Math.floor(seconds / 3600)).padStart(2, "0")}
          <span>:</span>
          {String(Math.floor(seconds / 60) % 60).padStart(2, "0")}
          <span>:</span>
          {String(seconds % 60).padStart(2, "0")}
        </div>
        <p className="muted">
          {timer
            ? timer.phase === "break"
              ? "休憩中（学習記録に含めません）"
              : timer.runningSince !== null
                ? "計測中"
                : "一時停止中"
            : "開始待ち"}
        </p>
        {timer && timer.mode !== "stopwatch" && elapsed >= limit && (
          <div className="notice">
            設定時間になりました。終了して保存すると、次のセットを開始できます。
          </div>
        )}
        <fieldset disabled={!!timer || timerBusy}>
          <Scope
            entities={entities}
            value={config}
            onChange={(v) => setConfig({ ...config, ...v })}
          />
          <div className="grid three">
            <label className="field">
              学習方法
              <select
                value={config.method}
                onChange={(e) =>
                  setConfig({ ...config, method: e.target.value })
                }
              >
                {["テキスト", "問題演習", "復習", "講義", "その他"].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            {config.mode !== "stopwatch" && (
              <label className="field">
                {config.mode === "pomodoro" ? "集中" : "設定"}時間（分）
                <input
                  type="number"
                  min="1"
                  max="720"
                  value={
                    config.mode === "pomodoro"
                      ? config.focusMinutes
                      : config.durationMinutes
                  }
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      [config.mode === "pomodoro"
                        ? "focusMinutes"
                        : "durationMinutes"]: +e.target.value,
                    })
                  }
                />
              </label>
            )}
            {config.mode === "pomodoro" && (
              <label className="field">
                休憩（分）
                <input
                  type="number"
                  min="1"
                  max="120"
                  value={config.breakMinutes}
                  onChange={(e) =>
                    setConfig({ ...config, breakMinutes: +e.target.value })
                  }
                />
              </label>
            )}
          </div>
        </fieldset>
        <div className="timer-controls">
          {!timer ? (
            <button
              className="primary"
              disabled={timerBusy}
              onClick={() =>
                timerAction(async () => {
                  if (!config.targetId)
                    throw new Error("学習対象を選んでください");
                  if (
                    config.mode !== "stopwatch" &&
                    (!config.durationMinutes ||
                      config.durationMinutes < 1 ||
                      !config.focusMinutes ||
                      config.focusMinutes < 1 ||
                      !config.breakMinutes ||
                      config.breakMinutes < 1)
                  )
                    throw new Error("時間は1分以上で入力してください");
                  await setPreferences({ lastTimer: config });
                  await startTimer(config);
                })
              }
            >
              <Play size={19} />
              計測を開始
            </button>
          ) : (
            <>
              <button
                className="secondary"
                disabled={timerBusy}
                onClick={() =>
                  timerAction(() =>
                    timer.runningSince !== null
                      ? pauseTimer(timer.token)
                      : resumeTimer(timer.token),
                  )
                }
              >
                {timer.runningSince !== null ? <Pause size={18} /> : <Play size={18} />}
                {timer.runningSince !== null ? "一時停止" : "再開"}
              </button>
              <button
                className="primary"
                disabled={timerBusy}
                onClick={() => void timerAction(finish)}
              >
                <Square size={17} />
                終了・保存
              </button>
              <button
                className="secondary timer-cancel"
                disabled={timerBusy}
                onClick={() =>
                  void timerAction(async () => {
                    if (
                      !confirm(
                        "今回の計測をキャンセルしますか？学習記録には保存されません。保存済みの記録は変更しません。",
                      )
                    )
                      return;
                    await cancelTimer(timer.token);
                    setTimerMessage(
                      "計測をキャンセルしました。学習記録には保存していません。",
                    );
                  })
                }
              >
                計測をキャンセル
              </button>
            </>
          )}
          {!timer && config.mode === "pomodoro" && (
            <button
              className="secondary"
              disabled={timerBusy}
              onClick={() =>
                timerAction(() => startTimer({ ...config, phase: "break" }))
              }
            >
              休憩を計る
            </button>
          )}
        </div>
        <small className="muted">
          計測状態は自動保存されます。画面を閉じても、再起動時に復元します。
        </small>
      </section>
      <StudyHistory
        sessions={sessions}
        entities={entities}
        filter={filter}
        onFilter={setFilter}
        onExport={() => {
          const link = document.createElement("a");
          link.href = URL.createObjectURL(
            new Blob([sessionsToCSV(sessions)], { type: "text/csv" }),
          );
          link.download = "study-records.csv";
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        }}
        onEdit={(session) => {
          setEditing(session);
          setManual(true);
          setMinutes(session.minutes);
          setMemo(session.memo);
          setConfig({
            ...config,
            targetId: session.targetId,
            subjectId: session.subjectId,
            unitId: session.unitId,
            method: session.method,
          });
          const date = new Date(session.segments[0].start);
          setDate(
            localDate(date) +
              "T" +
              String(date.getHours()).padStart(2, "0") +
              ":" +
              String(date.getMinutes()).padStart(2, "0"),
          );
        }}
        onTrash={(session) => {
          if (confirm("この学習記録をゴミ箱に移しますか？"))
            run(() => trashEntity(session.id), onError);
        }}
      />
    </>
  );
}
function PlanView({
  entities,
  prefs,
  onError,
}: {
  entities: Entity[];
  prefs: Preferences;
  onError: (e: unknown) => void;
}) {
  const targets = entities.filter((e) => e.kind === "target") as Target[];
  const [tab, setTab] = useState("学習計画"),
    [selected, setSelected] = useState(""),
    [edit, setEdit] = useState<Entity | null>(null),
    [kind, setKind] = useState<"target" | "subject" | "unit">("target"),
    [form, setForm] = useState<Record<string, any>>({
      title: "",
      examDate: "",
      goalMinutes: 600,
      passCriteria: "",
      importance: 3,
      mastery: 0,
      requiredMinutes: 300,
      status: "未着手",
      subjectId: "",
    }),
    [showForm, setShowForm] = useState(false),
    [preview, setPreview] = useState<PlanPreview | null>(null),
    [planPrefs, setPlanPrefs] = useState<Preferences>(prefs);
  const [formRef, showEditor] = useActionFocus<HTMLFormElement>();
  const formOrigin = useReturnPoint();
  const previewRef = useRef<HTMLElement>(null);
  useRevealOnChange(preview, previewRef);
  const closeEditor = () => {
    setShowForm(false);
    formOrigin.restore();
  };
  useEffect(() => setPlanPrefs(prefs), [prefs]);
  const target = targets.find((t) => t.id === (selected || targets[0]?.id));
  const subjects = entities.filter(
    (e) => e.kind === "subject" && e.targetId === target?.id,
  ) as Subject[];
  const tasks = (
    entities.filter(
      (e) => e.kind === "task" && e.targetId === target?.id,
    ) as Task[]
  ).sort((a, b) => a.date.localeCompare(b.date));
  const open = (k: typeof kind, e?: Entity, trigger?: HTMLElement) => {
    formOrigin.capture(trigger);
    setKind(k);
    setEdit(e || null);
    setForm(
      e
        ? { ...e }
        : {
            title: "",
            examDate: "",
            goalMinutes: 600,
            passCriteria: "",
            importance: 3,
            mastery: 0,
            requiredMinutes: 300,
            status: "未着手",
            subjectId: subjects[0]?.id || "",
          },
    );
    setShowForm(true);
    showEditor();
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) throw new Error("名前を入力してください");
    if (edit && !confirm("この学習対象の設定を更新しますか？")) return;
    if (kind !== "target" && !target)
      throw new Error("学習対象を先に登録してください");
    const result = await saveEntity(
      {
        ...edit,
        ...form,
        kind,
        title: form.title.trim(),
        ...(kind === "target" ? {} : { targetId: target?.id }),
      },
      edit?.version,
    );
    if (kind === "target") setSelected(result.id);
    closeEditor();
  };
  const calculate = async () => {
    if (!target) throw new Error("学習対象を登録してください");
    if (!target.examDate) throw new Error("試験日を設定してください");
    if (!subjects.length)
      throw new Error("必要学習時間を設定した科目を登録してください");
    const proposal = generatePlan({
      target,
      subjects,
      sessions: entities.filter((e) => e.kind === "session") as Session[],
      tasks: entities.filter((e) => e.kind === "task") as Task[],
      preferences: planPrefs,
      cards: entities.filter((e) => e.kind === "card") as Flashcard[],
    });
    await setPreferences(planPrefs);
    setPreview(proposal);
  };
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>学習計画</h1>
          <p className="muted">
            試験日・学習可能時間・習熟度から計画を作成します。
          </p>
        </div>
        <button className="primary" onClick={(e) => open("target", undefined, e.currentTarget)}>
          <Plus size={18} />
          学習対象を追加
        </button>
      </div>
      <div className="tabs">
        {["学習計画", "対象・科目・単元"].map((t) => (
          <button
            key={t}
            className={tab === t ? "active" : ""}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </div>
      {targets.length > 0 && (
        <label className="field target-select">
          学習対象
          <select
            disabled={showForm}
            value={target?.id || ""}
            onChange={(e) => {
              setSelected(e.target.value);
              setPreview(null);
            }}
          >
            {targets.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {showForm && (
        <form
          className="panel stack view-focus"
          ref={formRef}
          tabIndex={-1}
          onSubmit={(e) => run(() => save(e), onError)}
        >
          <div className="section-heading">
            <h2>
              {edit ? "編集" : "登録"}：
              {kind === "target"
                ? "学習対象"
                : kind === "subject"
                  ? "科目"
                  : "単元"}
            </h2>
            <button
              type="button"
              className="text-button"
              onClick={closeEditor}
            >
              閉じる
            </button>
          </div>
          <label className="field">
            名前
            <input
              required
              maxLength={200}
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </label>
          {kind === "target" ? (
            <div className="grid three">
              <label className="field">
                試験日（任意）
                <input
                  type="date"
                  value={form.examDate}
                  onChange={(e) =>
                    setForm({ ...form, examDate: e.target.value })
                  }
                />
              </label>
              <label className="field">
                目標学習時間（時間）
                <input
                  type="number"
                  inputMode="decimal"
                  step={
                    edit && Number(edit.goalMinutes) % 60 !== 0 ? "any" : "1"
                  }
                  min="0"
                  max="876000"
                  required
                  value={form.goalMinutes / 60}
                  onChange={(e) =>
                    setForm({ ...form, goalMinutes: +e.target.value * 60 })
                  }
                />
              </label>
              <label className="field">
                合格基準（任意）
                <input
                  value={form.passCriteria}
                  onChange={(e) =>
                    setForm({ ...form, passCriteria: e.target.value })
                  }
                />
              </label>
            </div>
          ) : (
            <>
              {kind === "unit" && (
                <label className="field">
                  科目
                  <select
                    required
                    disabled={!!edit}
                    value={form.subjectId}
                    onChange={(e) =>
                      setForm({ ...form, subjectId: e.target.value })
                    }
                  >
                    <option value="">選択</option>
                    {subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="grid three">
                <label className="field">
                  重要度（1〜5）
                  <input
                    type="number"
                    min="1"
                    max="5"
                    required
                    value={form.importance}
                    onChange={(e) =>
                      setForm({ ...form, importance: +e.target.value })
                    }
                  />
                </label>
                <label className="field">
                  習熟度（%）
                  <input
                    type="number"
                    min="0"
                    max="100"
                    required
                    value={form.mastery}
                    onChange={(e) =>
                      setForm({ ...form, mastery: +e.target.value })
                    }
                  />
                </label>
                <label className="field">
                  学習状況
                  <select
                    value={form.status}
                    onChange={(e) =>
                      setForm({ ...form, status: e.target.value })
                    }
                  >
                    {["未着手", "学習中", "復習中", "完了"].map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
              </div>
              {kind === "subject" && (
                <label className="field">
                  必要学習時間（時間）
                  <input
                    type="number"
                    inputMode="decimal"
                    step={
                      edit && Number(edit.requiredMinutes) % 60 !== 0
                        ? "any"
                        : "1"
                    }
                    min="0"
                    max="876000"
                    required
                    value={form.requiredMinutes / 60}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        requiredMinutes: +e.target.value * 60,
                      })
                    }
                  />
                </label>
              )}
            </>
          )}
          <div>
            <button className="primary">保存</button>
          </div>
        </form>
      )}
      {!target ? (
        <section className="panel empty">
          <GraduationCap size={40} />
          <h2>学習対象がありません</h2>
          <p>学習対象を登録すると、科目と計画を設定できます。</p>
          <button className="primary" onClick={(e) => open("target", undefined, e.currentTarget)}>
            最初の学習対象を登録
          </button>
        </section>
      ) : tab === "対象・科目・単元" ? (
        <section className="panel">
          <div className="section-heading">
            <div>
              <h2>{target.title}</h2>
              <p className="muted">
                目標 {fmt(target.goalMinutes)} ·{" "}
                {target.examDate || "日程未設定"} ·{" "}
                {target.passCriteria || "合格基準未設定"}
              </p>
            </div>
            <div className="row">
              <button
                className="secondary"
                onClick={(e) => open("target", target, e.currentTarget)}
              >
                編集
              </button>
              <button
                className="icon-button"
                aria-label="学習対象をゴミ箱へ"
                onClick={() => {
                  if (
                    confirm(
                      "この対象をゴミ箱に移しますか？関連する学習記録は保持します。",
                    )
                  )
                    run(() => trashEntity(target.id), onError);
                }}
              >
                <Trash2 size={17} />
              </button>
            </div>
          </div>
          <div className="row">
            <button className="secondary" onClick={(e) => open("subject", undefined, e.currentTarget)}>
              <Plus size={16} />
              科目
            </button>
            <button
              className="secondary"
              disabled={!subjects.length}
              onClick={(e) => open("unit", undefined, e.currentTarget)}
            >
              <Plus size={16} />
              単元
            </button>
          </div>
          {subjects.length ? (
            subjects.map((s) => (
              <div key={s.id} className="subject-block">
                <div className="row spread">
                  <div>
                    <h3>{s.title}</h3>
                    <span className="muted">
                      重要度 {s.importance} · 習熟度 {s.mastery}% · 必要{" "}
                      {fmt(s.requiredMinutes)} · {s.status}
                    </span>
                  </div>
                  <div className="row">
                    <button
                      className="icon-button"
                      aria-label={`${s.title}を編集`}
                      onClick={(e) => open("subject", s, e.currentTarget)}
                    >
                      <Pencil size={17} />
                    </button>
                    <button
                      className="icon-button"
                      aria-label={`${s.title}をゴミ箱へ`}
                      onClick={() => {
                        if (
                          confirm(
                            "この科目をゴミ箱に移しますか？記録は保持します。",
                          )
                        )
                          run(() => trashEntity(s.id), onError);
                      }}
                    >
                      <Trash2 size={17} />
                    </button>
                  </div>
                </div>
                {entities
                  .filter((e) => e.kind === "unit" && e.subjectId === s.id)
                  .map((u) => (
                    <div className="unit-row" key={u.id}>
                      <span>
                        {u.title}{" "}
                        <small className="muted">
                          習熟度 {Number(u.mastery)}% · {String(u.status)}
                        </small>
                      </span>
                      <div className="row">
                        <button
                          className="icon-button"
                          aria-label={`${u.title}を編集`}
                          onClick={(e) => open("unit", u, e.currentTarget)}
                        >
                          <Pencil size={16} />
                        </button>
                        <button
                          className="icon-button"
                          aria-label={`${u.title}をゴミ箱へ`}
                          onClick={() => {
                            if (confirm("単元をゴミ箱に移しますか？"))
                              run(() => trashEntity(u.id), onError);
                          }}
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            ))
          ) : (
            <div className="empty">
              <p>
                科目ごとに必要時間と習熟度を設定すると、計画を作成できます。
              </p>
            </div>
          )}
        </section>
      ) : (
        <>
          <section className="panel stack">
            <div className="section-heading">
              <h2>学習できる時間</h2>
              <button
                className="text-button"
                onClick={() => {
                  setTab("対象・科目・単元");
                }}
              >
                科目・試験日を設定
                <ChevronRight size={16} />
              </button>
            </div>
            <p className="muted">
              曜日ごとの時間（分）を入力してください。複数の学習対象のタスクも考慮します。
            </p>
            <div className="weekday-grid">
              {["月", "火", "水", "木", "金", "土", "日"].map((d, i) => (
                <label className="field" key={d}>
                  {d}
                  <input
                    type="number"
                    min="0"
                    max="1440"
                    value={planPrefs.weekdayMinutes[i]}
                    onChange={(e) =>
                      setPlanPrefs({
                        ...planPrefs,
                        weekdayMinutes: planPrefs.weekdayMinutes.map((m, j) =>
                          i === j ? +e.target.value : m,
                        ),
                      })
                    }
                  />
                </label>
              ))}
            </div>
            <div className="grid three">
              <label className="field">
                復習の割合（%）
                <input
                  type="number"
                  min="0"
                  max="80"
                  value={Math.round(planPrefs.reviewRatio * 100)}
                  onChange={(e) =>
                    setPlanPrefs({
                      ...planPrefs,
                      reviewRatio: +e.target.value / 100,
                    })
                  }
                />
              </label>
              <label className="field">
                試験直前の予備日
                <input
                  type="number"
                  min="0"
                  max="30"
                  value={planPrefs.bufferDays}
                  onChange={(e) =>
                    setPlanPrefs({ ...planPrefs, bufferDays: +e.target.value })
                  }
                />
              </label>
              <label className="field">
                学習できない日（改行区切り）
                <textarea
                  placeholder="2026-12-01"
                  value={planPrefs.unavailableDates.join("\n")}
                  onChange={(e) =>
                    setPlanPrefs({
                      ...planPrefs,
                      unavailableDates: e.target.value
                        .split(/\n|,/)
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                />
              </label>
            </div>
            <div>
              <button
                className="primary"
                onClick={() => run(calculate, onError)}
              >
                計画案をプレビュー
              </button>
            </div>
            <small className="muted">
              完了済み・過去のタスクを保持し、未完了分を再配分します。
            </small>
          </section>
          {preview && (
            <section className="panel stack view-focus" ref={previewRef} tabIndex={-1} aria-label="新しい計画案">
              <h2>新しい計画案</h2>
              <div className="grid three">
                <div className="stat">
                  必要時間<strong>{fmt(preview.requiredMinutes)}</strong>
                </div>
                <div className="stat">
                  利用可能<strong>{fmt(preview.availableMinutes)}</strong>
                </div>
                <div className="stat">
                  不足時間<strong>{fmt(preview.shortageMinutes)}</strong>
                </div>
              </div>
              {preview.shortageMinutes > 0 && (
                <div className="notice">
                  現在の条件では {fmt(preview.shortageMinutes)}{" "}
                  不足します。学習時間・必要時間を調整できます。
                </div>
              )}
              <div className="scroll-list">
                {preview.tasks.map((t) => (
                  <div className="record-row" key={t.id}>
                    <span>{t.date}</span>
                    <span>
                      {titleOf(entities, t.subjectId)} ·{" "}
                      {t.review ? "復習" : "学習"}
                    </span>
                    <strong>{fmt(t.minutes)}</strong>
                  </div>
                ))}
              </div>
              <p className="muted">
                将来の未完了タスク {preview.replaceTaskIds.length}{" "}
                件をゴミ箱に移し、新しいタスクを追加します。
              </p>
              <div className="row">
                <button
                  className="primary"
                  onClick={() => {
                    if (
                      confirm(
                        "プレビューした計画に反映しますか？完了済み・過去のタスクは保持します。",
                      )
                    )
                      run(async () => {
                        await applyPlan(preview);
                        setPreview(null);
                      }, onError);
                  }}
                >
                  この計画を承認・反映
                </button>
                <button className="secondary" onClick={() => setPreview(null)}>
                  取り消す
                </button>
              </div>
            </section>
          )}
          <section className="panel">
            <div className="section-heading">
              <h2>学習タスク</h2>
              <span className="muted">
                {tasks.filter((t) => t.completed).length} / {tasks.length} 完了
              </span>
            </div>
            {tasks.length ? (
              tasks.map((t) => (
                <label className="task-row" key={t.id}>
                  <input
                    type="checkbox"
                    checked={t.completed}
                    onChange={() => {
                      if (confirm("タスクの完了状態を変更しますか？"))
                        run(
                          () =>
                            saveEntity(
                              { ...t, completed: !t.completed },
                              t.version,
                            ),
                          onError,
                        );
                    }}
                  />
                  <span className={t.completed ? "completed" : ""}>
                    {t.date} · {titleOf(entities, t.subjectId)}
                    <small className="muted">
                      {t.review ? "復習" : "学習"}
                    </small>
                  </span>
                  <strong>{fmt(t.minutes)}</strong>
                </label>
              ))
            ) : (
              <div className="empty">
                <CalendarDays size={30} />
                <p>上の条件を設定して、計画案を作成してください。</p>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}
