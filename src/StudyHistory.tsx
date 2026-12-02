import { useMemo, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Pencil,
  Trash2,
} from "lucide-react";
import { today, type Entity, type Session } from "./models";
import {
  calendarDuration,
  historyDuration,
  monthDate,
  monthlyHistory,
  shiftMonth,
} from "./history";
import { useActionFocus } from "./navigation";

type Props = {
  sessions: Session[];
  entities: Entity[];
  onEdit: (session: Session) => void;
  onTrash: (session: Session) => void;
  onExport: () => void;
  filter: string;
  onFilter: (filter: string) => void;
};
export function StudyHistory({
  sessions,
  entities,
  onEdit,
  onTrash,
  onExport,
  filter,
  onFilter,
}: Props) {
  const [view, setView] = useState<"list" | "month">("list");
  const [month, setMonth] = useState(today().slice(0, 7));
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [calendarRef, showCalendar] = useActionFocus<HTMLDivElement>();
  const [detailRef, showDetails] = useActionFocus<HTMLDivElement>();
  const summary = useMemo(
    () => monthlyHistory(sessions, month),
    [sessions, month],
  );
  const previous = shiftMonth(month, -1),
    next = shiftMonth(month, 1);
  const setDisplayMonth = (value: string) => {
    setMonth(value);
    setSelectedDate(null);
  };
  const rows =
    view === "list"
      ? sessions.map((session) => ({ session, minutes: session.minutes }))
      : (summary?.records || [])
          .filter((row) => !selectedDate || row.days[selectedDate] > 0)
          .map((row) => ({
            session: row.session,
            minutes: selectedDate ? row.days[selectedDate] : row.minutes,
          }));
  const title = (id?: string) =>
    entities.find((e) => e.id === id)?.title || "未分類";
  const date = monthDate(month);
  const monthTitle = date
    ? `${date.getFullYear()}年${date.getMonth() + 1}月`
    : "年月未選択";
  const selectedMinutes = selectedDate
    ? summary?.days.find((day) => day.date === selectedDate)?.minutes || 0
    : summary?.totalMinutes || 0;
  return (
    <section className="panel study-history" aria-label="学習記録">
      <div className="section-heading">
        <h2>
          学習記録 <span className="count">{sessions.length}</span>
        </h2>
        <div className="row history-tools">
          <select
            aria-label="学習記録の絞り込み"
            value={filter}
            onChange={(e) => onFilter(e.target.value)}
          >
            <option value="">すべての対象</option>
            {entities
              .filter((e) => e.kind === "target" && !e.deletedAt)
              .map((e) => (
                <option key={e.id} value={e.id}>
                  {e.title}
                </option>
              ))}
          </select>
          <button
            className="icon-button"
            aria-label="全期間のCSV出力"
            title="絞り込み対象の全期間をCSV出力"
            onClick={onExport}
          >
            <Download size={18} />
          </button>
        </div>
      </div>
      <div className="tabs" role="group" aria-label="学習記録の表示">
        <button
          className={view === "list" ? "active" : ""}
          aria-pressed={view === "list"}
          onClick={() => setView("list")}
        >
          一覧
        </button>
        <button
          className={view === "month" ? "active" : ""}
          aria-pressed={view === "month"}
          onClick={() => {
            setView("month");
            showCalendar();
          }}
        >
          月間
        </button>
      </div>
      {view === "month" && (
        <div
          className="stack view-focus"
          tabIndex={-1}
          ref={calendarRef}
          role="region"
          aria-label="月間の学習記録"
        >
          <div className="history-month-controls">
            <button
              className="icon-button"
              aria-label="前の月"
              disabled={!previous}
              onClick={() => previous && setDisplayMonth(previous)}
            >
              <ChevronLeft size={20} />
            </button>
            <label className="field">
              表示する月
              <input
                type="month"
                min="1000-01"
                max="9999-12"
                aria-label="表示する月"
                value={month}
                onChange={(e) => setDisplayMonth(e.target.value)}
              />
            </label>
            <button
              className="icon-button"
              aria-label="次の月"
              disabled={!next}
              onClick={() => next && setDisplayMonth(next)}
            >
              <ChevronRight size={20} />
            </button>
            <button
              className="secondary"
              onClick={() => setDisplayMonth(today().slice(0, 7))}
            >
              今月
            </button>
          </div>
          {summary ? (
            <>
              <div className="history-month-summary" aria-label="月間集計">
                <div>
                  <small>月合計</small>
                  <strong>{historyDuration(summary.totalMinutes)}</strong>
                </div>
                <div>
                  <small>学習日数</small>
                  <strong>{summary.studyDays}日</strong>
                </div>
                <div>
                  <small>記録数</small>
                  <strong>{summary.records.length}件</strong>
                </div>
              </div>
              <table className="history-calendar">
                <caption>{monthTitle} · 日別表示は時間:分</caption>
                <thead>
                  <tr>
                    {["月", "火", "水", "木", "金", "土", "日"].map((day) => (
                      <th key={day} scope="col">
                        {day}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {Array.from(
                    {
                      length: Math.ceil(
                        (summary.offset + summary.days.length) / 7,
                      ),
                    },
                    (_, week) => (
                      <tr key={week}>
                        {Array.from({ length: 7 }, (_, weekday) => {
                          const day =
                            summary.days[week * 7 + weekday - summary.offset];
                          return (
                            <td key={weekday}>
                              {day && (
                                <button
                                  className="history-day"
                                  data-studied={
                                    day.minutes > 0 ? "true" : undefined
                                  }
                                  aria-label={`${day.date} 学習時間 ${historyDuration(day.minutes)}`}
                                  aria-pressed={selectedDate === day.date}
                                  aria-current={
                                    day.date === today() ? "date" : undefined
                                  }
                                  onClick={() => {
                                    setSelectedDate(day.date);
                                    showDetails();
                                  }}
                                >
                                  <span>{day.day}</span>
                                  <strong>
                                    {calendarDuration(day.minutes)}
                                  </strong>
                                </button>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </>
          ) : (
            <p role="status" className="notice">
              年月を選択してください。
            </p>
          )}
        </div>
      )}
      <div
        className="history-records view-focus"
        ref={detailRef}
        tabIndex={-1}
        role="region"
        aria-label="表示中の学習記録"
      >
        {view === "month" && summary && (
          <div className="row spread history-day-heading">
            <div>
              <h3>
                {selectedDate
                  ? `${Number(selectedDate.slice(5, 7))}月${Number(selectedDate.slice(8))}日の記録`
                  : `${monthTitle}の記録`}
              </h3>
              <p className="muted">
                {historyDuration(selectedMinutes)} · {rows.length}件
              </p>
            </div>
            {selectedDate && (
              <button
                onClick={() => {
                  setSelectedDate(null);
                  showDetails();
                }}
              >
                月全体を見る
              </button>
            )}
          </div>
        )}
        {rows.length ? (
          rows.map(({ session, minutes }) => (
            <article className="record-row" key={session.id}>
              <div>
                <strong>
                  {title(session.targetId)} · {title(session.subjectId)}
                </strong>
                <small className="muted">
                  {new Date(
                    session.segments[0]?.start || session.createdAt,
                  ).toLocaleString("ja-JP")}{" "}
                  · {session.method}
                </small>
                {session.memo && <p>{session.memo}</p>}
                {view === "month" &&
                  Math.abs(minutes - session.minutes) > 0.00001 && (
                    <small className="muted">
                      {selectedDate ? "この日" : "この月"}{" "}
                      {historyDuration(minutes)} / 記録全体{" "}
                      {historyDuration(session.minutes)}
                    </small>
                  )}
              </div>
              <strong>{historyDuration(minutes)}</strong>
              <button
                className="icon-button"
                aria-label="記録を編集"
                onClick={() => onEdit(session)}
              >
                <Pencil size={17} />
              </button>
              <button
                className="icon-button"
                aria-label="記録をゴミ箱へ"
                onClick={() => onTrash(session)}
              >
                <Trash2 size={17} />
              </button>
            </article>
          ))
        ) : (
          <p className="empty">
            {view === "month"
              ? selectedDate
                ? "この日の学習記録はありません。"
                : "この月の学習記録はありません。"
              : "学習記録がありません。"}
          </p>
        )}
      </div>
    </section>
  );
}
