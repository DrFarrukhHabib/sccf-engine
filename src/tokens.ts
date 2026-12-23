/**
 * Every token on one list, with the stage it is at, and one token's whole story (redesign step 3, 22 December 2026).
 * A token is at exactly one stage: waiting for the Scholar, with the Checker, with the AI Analyst, or settled.
 */
import { WAITING_DRAFT } from "./review/approve";
import { CHECKER_RETURN } from "./review/checker";
import { REDRAFTS_SQL, SETTLED } from "./routes/analyst";
import { DETAIL_FIELDS } from "./details";

export type Stage = "you" | "checker" | "analyst" | "published" | "none";
export interface TokenRow {
  id: string; name: string; ticker: string; class: string | null;
  rulingId: string | null; status: string | null; code: string | null; approved: string | null; how: string | null;
  stage: Stage; item: string | null;
}

/** What clients are served: each token's newest approved ruling that was not withdrawn. */
export const PUBLISHED_SQL = `SELECT * FROM (
  SELECT r.asset_id, r.id AS ruling_id, r.status, r.code, s.at AS approved, s.role AS how,
    ROW_NUMBER() OVER (PARTITION BY r.asset_id ORDER BY s.at DESC, r.rowid DESC) AS rn
  FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND s.role IN ('approved', 'standing')
  WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')) WHERE rn = 1`;

/** Every token with its published result and stage. Two round trips, however many tokens. */
export async function tokenList(db: D1Database, onlyId?: string): Promise<TokenRow[]> {
  const [assets, pub, questions, drafts, told, reviewed, redrafts] = (await db.batch<Record<string, any>>([
    onlyId ? db.prepare("SELECT id, name, ticker, class FROM assets WHERE id = ?").bind(onlyId) : db.prepare("SELECT id, name, ticker, class FROM assets ORDER BY name COLLATE NOCASE"),
    db.prepare(PUBLISHED_SQL),
    // An open question: with the Checker while its finished answers are untested, otherwise waiting for him.
    db.prepare(`SELECT q.id, q.asset_id, (EXISTS (SELECT 1 FROM question_drafts d WHERE d.question_id = q.id)
      AND NOT EXISTS (SELECT 1 FROM question_checks k WHERE k.question_id = q.id)) AS untested FROM questions q WHERE q.answer IS NULL AND q.asset_id IS NOT NULL ORDER BY q.created_at`),
    db.prepare(`SELECT r.id, r.asset_id, EXISTS (SELECT 1 FROM draft_checks d WHERE d.ruling_id = r.id) AS tested,
      EXISTS (SELECT 1 FROM questions q WHERE q.answer IS NOT NULL AND q.applied = 0 AND (q.ruling_id = r.id OR (q.ruling_id IS NULL AND q.asset_id = r.asset_id)) AND q.answered_at > r.created_at) AS outdated
      FROM rulings r WHERE ${WAITING_DRAFT} ORDER BY r.created_at`),
    db.prepare(`SELECT DISTINCT q.asset_id FROM questions q WHERE q.answer IS NOT NULL AND q.applied = 0 AND q.asset_id IS NOT NULL AND NOT ${SETTLED}`),
    db.prepare("SELECT DISTINCT asset_id FROM rulings"),
    db.prepare(REDRAFTS_SQL),
  ])).map((r) => r.results);
  const published = new Map(pub.map((p) => [p.asset_id, p]));
  const stage = new Map<string, { stage: Stage; item: string | null }>();
  // Later lines win: what waits for him comes before everything else.
  for (const r of told) stage.set(r.asset_id, { stage: "analyst", item: null });
  for (const r of redrafts) stage.set(r.assetId, { stage: "analyst", item: null });
  for (const d of drafts) if (d.outdated) stage.set(d.asset_id, { stage: "analyst", item: null });
  for (const d of drafts) if (!d.outdated) stage.set(d.asset_id, d.tested ? { stage: "you", item: `d:${d.id}` } : { stage: "checker", item: null });
  for (const q of questions) stage.set(q.asset_id, q.untested ? { stage: "checker", item: null } : { stage: "you", item: `q:${q.id}` });
  const has = new Set(reviewed.map((r) => r.asset_id));
  return assets.map((a) => {
    const p = published.get(a.id);
    const at = stage.get(a.id) ?? { stage: p ? "published" as const : has.has(a.id) ? "none" as const : "analyst" as const, item: null };
    return { id: a.id, name: a.name, ticker: a.ticker, class: a.class, rulingId: p?.ruling_id ?? null, status: p?.status ?? null, code: p?.code ?? null, approved: p?.approved ?? null, how: p?.how ?? null, ...at };
  });
}

export type StoryKind = "published" | "draft" | "checked" | "returned" | "question" | "answer" | "withdrawn" | "details";
export interface StoryLine { at: string; kind: StoryKind; title: string; text: string | null; status?: string | null; code?: string | null; rulingId?: string | null }

/** Everything that happened to one token, newest first. One round trip. */
export async function tokenStory(db: D1Database, id: string): Promise<StoryLine[]> {
  const of = (sql: string) => db.prepare(sql).bind(id);
  const [drafts, signed, checks, qchecks, questions, withdrawn, details] = (await db.batch<Record<string, any>>([
    of("SELECT id, status, code, created_at AS at FROM rulings WHERE asset_id = ?"),
    of("SELECT r.id, r.status, r.code, s.at, s.role FROM signatures s JOIN rulings r ON r.id = s.ruling_id WHERE r.asset_id = ? AND s.role IN ('approved', 'standing')"),
    of("SELECT ruling_id AS id, verdict, summary, at FROM draft_checks WHERE asset_id = ?"),
    of("SELECT question, verdict, summary, at FROM question_checks WHERE asset_id = ?"),
    of("SELECT question, answer, created_at, answered_at FROM questions WHERE asset_id = ?"),
    of("SELECT e.ruling_id AS id, e.at, e.detail FROM events e JOIN signatures s ON s.ruling_id = e.ruling_id AND s.role IN ('approved', 'standing') WHERE e.asset_id = ? AND e.type = 'Return'"),
    of("SELECT field, old_value, new_value, note, at FROM asset_detail_changes WHERE asset_id = ?"),
  ])).map((r) => r.results);
  // A ruling published from a finished answer was never a separate draft.
  const direct = new Set(signed.filter((s) => drafts.some((d) => d.id === s.id && d.at === s.at)).map((s) => s.id));
  const verdict = (v: string) => v === "passed" ? { kind: "checked" as const, title: "Passed by the Checker" }
    : v === "returned" ? { kind: "returned" as const, title: "Sent back by the Checker" } : { kind: "checked" as const, title: "The Checker left a concern for you" };
  const lines: StoryLine[] = [
    ...drafts.filter((d) => !direct.has(d.id)).map((d) => ({ at: d.at, kind: "draft" as const, title: "New draft by the AI Analyst", text: null, status: d.status, code: d.code, rulingId: d.id })),
    ...signed.map((s) => ({ at: s.at, kind: "published" as const, title: "Published", text: s.role === "standing" ? "Confirmed automatically: nothing had changed" : "Approved by you", status: s.status, code: s.code, rulingId: s.id })),
    ...checks.map((k) => ({ at: k.at, ...verdict(k.verdict), text: k.summary, rulingId: k.id })),
    ...qchecks.map((k) => ({ at: k.at, ...verdict(k.verdict), title: `${verdict(k.verdict).title}: the question`, text: k.summary })),
    ...withdrawn.map((w) => ({ at: w.at, kind: "withdrawn" as const, title: "Withdrawn by you", text: String(w.detail ?? "").replace(/^Withdrawn: /, "") || null, rulingId: w.id })),
    ...details.map((d) => ({ at: d.at, kind: "details" as const, title: `${DETAIL_FIELDS[d.field as keyof typeof DETAIL_FIELDS] ?? d.field} corrected`, text: `${d.old_value ?? "none"} → ${d.new_value ?? "none"}. ${d.note}` })),
  ];
  for (const q of questions) {
    if (String(q.question).startsWith(CHECKER_RETURN)) continue; // told by the Checker's own line
    if (/^(Returned|Reopened) by the Scholar/.test(q.question)) {
      lines.push({ at: q.answered_at, kind: "returned", title: q.question.startsWith("Reopened") ? "Reopened by you" : "Sent back by you", text: q.answer });
      continue;
    }
    lines.push({ at: q.created_at, kind: "question", title: "A question for you", text: q.question });
    if (q.answer) lines.push({ at: q.answered_at, kind: "answer", title: "Your answer", text: q.answer });
  }
  const t = (l: StoryLine) => Date.parse(/[T ]\d\d:/.test(l.at ?? "") ? l.at : `${l.at}T00:00:00Z`) || 0;
  return lines.map((l, i) => ({ l, i })).sort((a, b) => t(b.l) - t(a.l) || b.i - a.i).map((x) => x.l);
}
