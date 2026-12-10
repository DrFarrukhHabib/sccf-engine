/**
 * The AI Analyst runs as a Claude scheduled task every day at 02:00 Dubai time (UTC+4, no daylight saving),
 * which is 22:00 UTC the evening before (set by the Scholar on 10 December 2026). The engine cannot read the task, so the time is kept here;
 * change it if the Scholar changes the task's schedule.
 */
export const ANALYST_SCHEDULE_TEXT = "every day at 02:00 Dubai time";

/** The next run after `now`, in UTC. */
export function nextAnalystRun(now: Date = new Date()): Date {
  for (let d = 0; d < 8; d++) {
    const t = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + d, 22, 0));
    if (t > now) return t;
  }
  throw new Error("unreachable");
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A UTC time shown in Dubai time, e.g. "Fri 11 Dec, 02:13". */
export function dubaiTime(iso: string | Date): string {
  const d = new Date(new Date(iso).getTime() + 4 * 3600_000);
  const hh = String(d.getUTCHours()).padStart(2, "0"), mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, ${hh}:${mm}`;
}
