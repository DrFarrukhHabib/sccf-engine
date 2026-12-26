/**
 * Database usage against what the Workers Paid plan includes (since 25 December 2026; checked the next day on
 * developers.cloudflare.com): 25 billion rows read and 50 million written a month, 5 GB stored. Nothing stops above
 * these amounts, but Cloudflare charges for it. Compared per day: a thirtieth of the month. A database holds at most 10 GB.
 *
 * The database's own size comes from D1's per-query result (meta.size_after) and needs no setup. Daily reads and
 * writes come only from Cloudflare's GraphQL Analytics API, which needs two Worker secrets: CF_ACCOUNT_ID and
 * CF_ANALYTICS_TOKEN (a token with the Account Analytics Read permission).
 */
import type { Check, Level } from "./health";
import { worst } from "./health";

export const LIMITS = { rowsRead: Math.floor(25_000_000_000 / 30), rowsWritten: Math.floor(50_000_000 / 30), dbBytes: 10_000_000_000, accountBytes: 5_000_000_000 };
/** Early warning, then danger, as a share of a limit. */
export const AMBER_SHARE = 0.6;
export const RED_SHARE = 0.85;

export interface UsageEnv { DB: D1Database; CF_ACCOUNT_ID?: string; CF_ANALYTICS_TOKEN?: string }
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const levelOf = (used: number, limit: number): Level => (used >= limit * RED_SHARE ? "red" : used >= limit * AMBER_SHARE ? "amber" : "green");
const pct = (used: number, limit: number) => `${Math.round((used / limit) * 100)}%`;
const count = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n.toLocaleString("en-US"));
const mb = (n: number) => (n >= 1_000_000_000 ? `${(n / 1_000_000_000).toFixed(2)} GB` : `${Math.round(n / 1_000_000)} MB`);

export interface DayUsage { date: string; rowsRead: number; rowsWritten: number }
export interface AccountUsage { days: DayUsage[]; storageBytes: number | null }

const READS_QUERY = `query D1Usage($accountTag: string!, $start: Date!, $end: Date!) {
  viewer { accounts(filter: { accountTag: $accountTag }) {
    d1AnalyticsAdaptiveGroups(limit: 100, filter: { date_geq: $start, date_leq: $end }) { sum { rowsRead rowsWritten } dimensions { date } }
  } }
}`;
const STORAGE_QUERY = `query D1Storage($accountTag: string!, $start: Date!, $end: Date!) {
  viewer { accounts(filter: { accountTag: $accountTag }) {
    d1StorageAdaptiveGroups(limit: 1000, filter: { date_geq: $start, date_leq: $end }) { max { databaseSizeBytes } dimensions { date databaseId } }
  } }
}`;

async function graphql(query: string, accountId: string, token: string, now: Date, f: Fetch): Promise<any> {
  const day = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString().slice(0, 10);
  const res = await f("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables: { accountTag: accountId, start: day(1), end: day(0) } }),
  });
  if (!res.ok) throw new Error(`Cloudflare answered ${res.status}`);
  const body = await res.json<any>();
  if (body.errors?.length) throw new Error(String(body.errors[0]?.message ?? "unknown error"));
  const account = body.data?.viewer?.accounts?.[0];
  if (!account) throw new Error("no account in the answer (check CF_ACCOUNT_ID)");
  return account;
}

/**
 * Yesterday's and today's account-wide reads and writes (UTC days), and the account's total storage.
 * Storage is asked for separately and is null if Cloudflare does not answer it, so it never hides reads and writes.
 */
export async function fetchAccountUsage(accountId: string, token: string, now: Date, f: Fetch = (u, i) => fetch(u, i)): Promise<AccountUsage> {
  const reads = await graphql(READS_QUERY, accountId, token, now, f);
  const byDate = new Map<string, DayUsage>();
  for (const g of reads.d1AnalyticsAdaptiveGroups ?? []) {
    const d = byDate.get(g.dimensions.date) ?? { date: g.dimensions.date, rowsRead: 0, rowsWritten: 0 };
    d.rowsRead += g.sum.rowsRead ?? 0; d.rowsWritten += g.sum.rowsWritten ?? 0;
    byDate.set(d.date, d);
  }
  // Storage: the newest day's size of each database, added up.
  let storageBytes: number | null = null;
  try {
    const storage: any[] = (await graphql(STORAGE_QUERY, accountId, token, now, f)).d1StorageAdaptiveGroups ?? [];
    if (storage.length) {
      const newest = storage.reduce((m, g) => (g.dimensions.date > m ? g.dimensions.date : m), "");
      storageBytes = storage.filter((g) => g.dimensions.date === newest).reduce((s, g) => s + (g.max?.databaseSizeBytes ?? 0), 0);
    }
  } catch { storageBytes = null; }
  return { days: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)), storageBytes };
}

/** One line covering reads, writes and storage; the level is the worst of them. */
export async function usageCheck(env: UsageEnv, now: Date, f?: Fetch): Promise<Check> {
  const base = { id: "usage", label: "Database usage" };
  const levels: Level[] = [];
  const parts: string[] = [];
  const size = (await env.DB.prepare("SELECT 1").run()).meta.size_after ?? 0;
  levels.push(levelOf(size, LIMITS.dbBytes));
  const sizeText = `database ${mb(size)} of 10 GB (${pct(size, LIMITS.dbBytes)})`;

  if (!env.CF_ACCOUNT_ID || !env.CF_ANALYTICS_TOKEN) {
    return { ...base, level: worst([...levels, "amber"]),
      reason: `Daily reads and writes are not connected yet (the Cloudflare analytics token is not set); ${sizeText}.` };
  }
  let usage: AccountUsage;
  try {
    usage = await fetchAccountUsage(env.CF_ACCOUNT_ID, env.CF_ANALYTICS_TOKEN, now, f);
  } catch (e) {
    return { ...base, level: worst([...levels, "amber"]), reason: `Could not read daily reads and writes from Cloudflare (${(e as Error).message}); ${sizeText}.` };
  }
  // The busier of yesterday (a full day) and today so far.
  const reads = Math.max(0, ...usage.days.map((d) => d.rowsRead));
  const writes = Math.max(0, ...usage.days.map((d) => d.rowsWritten));
  levels.push(levelOf(reads, LIMITS.rowsRead), levelOf(writes, LIMITS.rowsWritten));
  parts.push(`busiest day ${count(reads)} of ${count(LIMITS.rowsRead)} rows read (${pct(reads, LIMITS.rowsRead)}) and ${count(writes)} of ${count(LIMITS.rowsWritten)} written (${pct(writes, LIMITS.rowsWritten)})`);
  parts.push(sizeText);
  if (usage.storageBytes !== null) {
    levels.push(levelOf(usage.storageBytes, LIMITS.accountBytes));
    parts.push(`account storage ${mb(usage.storageBytes)} of 5 GB (${pct(usage.storageBytes, LIMITS.accountBytes)})`);
  }
  const level = worst(levels);
  const lead = level === "red" ? "Close to what the plan includes: " : level === "amber" ? "Early warning, over 60% of what the plan includes: " : "";
  const text = parts.join("; ");
  return { ...base, level, reason: `${lead}${lead ? text : text.charAt(0).toUpperCase() + text.slice(1)}.` };
}
