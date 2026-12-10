/**
 * The AI Analyst runs as a Claude scheduled task, weekdays at 02:13 Dubai time (UTC+4, no daylight saving),
 * which is 22:13 UTC from Sunday to Thursday. The engine cannot read the task, so the time is kept here;
 * change it if the Scholar changes the task's schedule.
 */
export const ANALYST_SCHEDULE_TEXT = "weekdays at 02:13 Dubai time";

/** The next run after `now`, in UTC. */
export function nextAnalystRun(now: Date = new Date()): Date {
  for (let d = 0; d < 8; d++) {
    const t = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + d, 22, 13));
    if (t > now && t.getUTCDay() <= 4) return t;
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
