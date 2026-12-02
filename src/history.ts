import { localDate, type Session } from "./models";
import { splitByDay } from "./timer";

export function monthDate(month: string): Date | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const [year, number] = month.split("-").map(Number);
  if (year < 1000) return null;
  const date = new Date(0);
  date.setHours(0, 0, 0, 0);
  date.setFullYear(year, number - 1, 1);
  return date;
}

export function shiftMonth(month: string, offset: number): string | null {
  const date = monthDate(month);
  if (!date || !Number.isInteger(offset)) return null;
  date.setMonth(date.getMonth() + offset);
  return date.getFullYear() >= 1000 && date.getFullYear() <= 9999
    ? localDate(date).slice(0, 7)
    : null;
}

export function monthlyHistory(sessions: Session[], month: string) {
  const start = monthDate(month);
  if (!start) return null;
  const end = new Date(start);
  end.setMonth(end.getMonth() + 1);
  const last = new Date(end);
  last.setDate(0);
  const days = Array.from({ length: last.getDate() }, (_, i) => ({
    date: `${month}-${String(i + 1).padStart(2, "0")}`,
    day: i + 1,
    minutes: 0,
  }));
  const records: {
    session: Session;
    minutes: number;
    days: Record<string, number>;
  }[] = [];
  for (const session of sessions) {
    if (session.deletedAt) continue;
    // Clip first so even long records are split over at most this month.
    const segments = session.segments
      .map((segment) => ({
        start: Math.max(segment.start, start.getTime()),
        end: Math.min(segment.end, end.getTime()),
      }))
      .filter((segment) => segment.end > segment.start);
    const portions = splitByDay(segments);
    const minutes = Object.values(portions).reduce(
      (sum, value) => sum + value,
      0,
    );
    if (minutes <= 0) continue;
    for (const day of days) day.minutes += portions[day.date] || 0;
    records.push({ session, minutes, days: portions });
  }
  return {
    month,
    days,
    records,
    offset: (start.getDay() + 6) % 7,
    totalMinutes: days.reduce((sum, day) => sum + day.minutes, 0),
    studyDays: days.filter((day) => day.minutes > 0).length,
  };
}

export function historyDuration(minutes: number): string {
  const total = Math.max(0, Math.floor(minutes * 60 + 0.000001));
  const hours = Math.floor(total / 3600),
    mins = Math.floor(total / 60) % 60,
    seconds = total % 60;
  return `${hours ? `${hours}時間` : ""}${mins}分${seconds ? `${seconds}秒` : ""}`;
}

export function calendarDuration(minutes: number): string {
  if (minutes <= 0) return "—";
  if (minutes < 1) return "<1分";
  const whole = Math.floor(minutes + 0.0000001);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
