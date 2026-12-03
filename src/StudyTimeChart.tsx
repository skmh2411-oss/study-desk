import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { localDate, type Entity, type Session } from "./models";
import { historyDuration, monthlyHistory, shiftMonth } from "./history";
import { splitByDay } from "./timer";

const methodColors = new Map([
  ["テキスト", "#2a9d8f"],
  ["問題演習", "#517bd0"],
  ["復習", "#d77942"],
  ["講義", "#9267bd"],
  ["その他", "#6d923e"],
]);
const colors = [
  "#2a9d8f",
  "#517bd0",
  "#d77942",
  "#9267bd",
  "#ba567d",
  "#6d923e",
  "#b78926",
  "#428aa3",
];

export function studyColor(id: string) {
  if (!id) return "#8795a8";
  let hash = 0;
  for (const char of id)
    hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0;
  return colors[hash % colors.length];
}

export function StudyTimeChart({
  dates,
  sessions,
  entities,
  groupBy,
  today,
}: {
  dates: string[];
  sessions: Session[];
  entities: Entity[];
  groupBy: "subject" | "method";
  today: string;
}) {
  const chartColor = (id: string) =>
    (groupBy === "method" && methodColors.get(id)) || studyColor(id);
  const days = new Map(dates.map((date) => [date, new Map<string, number>()]));
  const totals = new Map<string, number>();
  const subjects = new Map(
    entities
      .filter((entity) => entity.kind === "subject")
      .map((entity) => [entity.id, entity]),
  );
  const targets = new Map(
    entities
      .filter((entity) => entity.kind === "target")
      .map((entity) => [entity.id, entity.title]),
  );
  const subjectNames = new Map<string, number>();
  for (const subject of subjects.values()) {
    if (subject.title)
      subjectNames.set(
        subject.title,
        (subjectNames.get(subject.title) || 0) + 1,
      );
  }
  const nameOf = (id: string) => {
    if (groupBy === "method") return id || "未分類";
    const subject = subjects.get(id);
    if (!subject?.title) return "未分類";
    if ((subjectNames.get(subject.title) || 0) < 2) return subject.title;
    return `${subject.title}（${targets.get(subject.targetId || "") || "対象未分類"}）`;
  };
  for (const session of sessions) {
    const id =
      groupBy === "method"
        ? (session.method || "").trim()
        : subjects.has(session.subjectId)
          ? session.subjectId
          : "";
    for (const [date, minutes] of Object.entries(
      splitByDay(session.segments),
    )) {
      const day = days.get(date);
      if (!day || minutes <= 0) continue;
      day.set(id, (day.get(id) || 0) + minutes);
      totals.set(id, (totals.get(id) || 0) + minutes);
    }
  }

  const series = [...totals.entries()].sort(
    ([a], [b]) =>
      nameOf(a).localeCompare(nameOf(b), "ja") || a.localeCompare(b),
  );
  const dailyTotals = dates.map((date) =>
    [...(days.get(date)?.values() || [])].reduce(
      (sum, minutes) => sum + minutes,
      0,
    ),
  );
  const axisMax = Math.max(
    60,
    Math.ceil(Math.max(0, ...dailyTotals) / 60) * 60,
  );

  return (
    <>
      <div className="chart study-time-chart" aria-hidden="true">
        <div className="chart-labels">
          <span>{axisMax / 60}h</span>
          <span>{axisMax / 120}h</span>
          <span>0</span>
        </div>
        <div className="plot">
          <div className="gridline top" />
          <div className="gridline middle" />
          <div className="gridline bottom" />
          <div className={dates.length > 7 ? "bars dense-bars" : "bars"}>
            {dates.map((date, index) => {
              const label = date.slice(5).split("-").map(Number).join("/");
              const day = days.get(date);
              return (
                <div className="bar-col" key={date}>
                  <div
                    className="study-time-bar"
                    style={{
                      height: `${(dailyTotals[index] / axisMax) * 100}%`,
                    }}
                    title={`${date} ${historyDuration(dailyTotals[index])}`}
                  >
                    {series.map(([id]) => {
                      const minutes = day?.get(id);
                      return minutes ? (
                        <div
                          key={id}
                          style={{
                            flex: minutes,
                            backgroundColor: chartColor(id),
                          }}
                          title={`${date} ${nameOf(id)} ${historyDuration(minutes)}`}
                        />
                      ) : null;
                    })}
                  </div>
                  {(dates.length <= 7 ||
                    (index % 7 === 0 && index < dates.length - 4) ||
                    index === dates.length - 1) && (
                    <span
                      className={date === today ? "current-date" : undefined}
                    >
                      {label}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {series.length ? (
        <>
          <ul
            className="chart-legend study-chart-legend"
            aria-label="グラフの内訳"
          >
            {series.map(([id, minutes]) => (
              <li key={id}>
                <span
                  className="square"
                  style={{ backgroundColor: chartColor(id) }}
                  aria-hidden="true"
                />
                {nameOf(id)} <strong>{historyDuration(minutes)}</strong>
              </li>
            ))}
          </ul>
          <details className="chart-data">
            <summary>日別の内訳</summary>
            <ul>
              {dates.map(
                (date, index) =>
                  dailyTotals[index] > 0 && (
                    <li key={date}>
                      <strong>
                        {date} · {historyDuration(dailyTotals[index])}
                      </strong>
                      <ul>
                        {series.map(([id]) => {
                          const minutes = days.get(date)?.get(id);
                          return minutes ? (
                            <li key={id}>
                              {nameOf(id)} {historyDuration(minutes)}
                            </li>
                          ) : null;
                        })}
                      </ul>
                    </li>
                  ),
              )}
            </ul>
          </details>
        </>
      ) : (
        <p className="muted">この期間の学習記録はありません。</p>
      )}
    </>
  );
}

export function StudyTimePanel({
  sessions,
  entities,
  period,
  onPeriod,
  month,
  onMonth,
}: {
  sessions: Session[];
  entities: Entity[];
  period: "7" | "30" | "month";
  onPeriod: (period: "7" | "30" | "month") => void;
  month: string;
  onMonth: (month: string) => void;
}) {
  const [groupBy, setGroupBy] = useState<"subject" | "method">("subject");
  const now = new Date();
  const currentDate = localDate(now);
  const monthly = period === "month" ? monthlyHistory(sessions, month) : null;
  const previousMonth = shiftMonth(month, -1);
  const nextMonth = shiftMonth(month, 1);
  const dates =
    period === "month"
      ? monthly?.days.map((day) => day.date) || []
      : Array.from({ length: Number(period) }, (_, index) => {
          const date = new Date(now);
          date.setDate(now.getDate() - (Number(period) - 1 - index));
          return localDate(date);
        });
  return (
    <>
      <div className="section-heading">
        <h2>学習時間の推移</h2>
      </div>
      <div className="chart-controls">
        <select
          aria-label="グラフ表示期間"
          value={period}
          onChange={(event) => onPeriod(event.target.value as typeof period)}
        >
          <option value="7">過去7日間</option>
          <option value="30">過去30日間</option>
          <option value="month">月間</option>
        </select>
        {period === "month" && (
          <div className="chart-month-controls">
            <button
              className="icon-button"
              aria-label="グラフを前の月へ"
              disabled={!previousMonth}
              onClick={() => previousMonth && onMonth(previousMonth)}
            >
              <ChevronLeft size={18} />
            </button>
            <input
              type="month"
              aria-label="グラフに表示する月"
              min="1000-01"
              max="9999-12"
              value={month}
              onChange={(event) => onMonth(event.target.value)}
            />
            <button
              className="icon-button"
              aria-label="グラフを次の月へ"
              disabled={!nextMonth}
              onClick={() => nextMonth && onMonth(nextMonth)}
            >
              <ChevronRight size={18} />
            </button>
          </div>
        )}
        <select
          aria-label="グラフの色分け"
          value={groupBy}
          onChange={(event) => setGroupBy(event.target.value as typeof groupBy)}
        >
          <option value="subject">科目別</option>
          <option value="method">学習方法別</option>
        </select>
      </div>
      {monthly && (
        <p className="month-chart-total">
          月合計 <strong>{historyDuration(monthly.totalMinutes)}</strong> ·{" "}
          {monthly.studyDays}日
        </p>
      )}
      {dates.length ? (
        <StudyTimeChart
          dates={dates}
          sessions={sessions}
          entities={entities}
          groupBy={groupBy}
          today={currentDate}
        />
      ) : (
        <p className="muted">表示する年月を選んでください。</p>
      )}
    </>
  );
}
