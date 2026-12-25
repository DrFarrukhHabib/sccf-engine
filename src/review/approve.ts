import type { Answer, RulingRow } from "../db/types";
import { compare } from "./compare";
import { recordChanges } from "./published";

export class Refused extends Error {}

const now = () => new Date().toISOString();

export async function getRuling(db: D1Database, id: string): Promise<RulingRow> {
  const r = await db.prepare("SELECT * FROM rulings WHERE id = ?").bind(id).first<RulingRow>();
  if (!r) throw new Refused(`Ruling ${id} not found`);
  return r;
}

const hasSignature = async (db: D1Database, id: string) =>
  !!(await db.prepare("SELECT 1 FROM signatures WHERE ruling_id = ? AND role IN ('approved', 'standing')").bind(id).first());

const wasReturned = async (db: D1Database, id: string) =>
  !!(await db.prepare("SELECT 1 FROM events WHERE ruling_id = ? AND type = 'Return'").bind(id).first());

/** A ruling is public once it carries an approval or standing signature and was never returned. */
export async function isPublic(db: D1Database, rulingId: string): Promise<boolean> {
  return (await hasSignature(db, rulingId)) && !(await wasReturned(db, rulingId));
}

async function sign(db: D1Database, r: RulingRow, role: "approved" | "standing", by: string, detail: string) {
  const at = now();
  await db.batch([
    db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, ?, ?, ?)").bind(r.id, role, by, at),
    db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES (?, ?, 'Approval', ?, ?)").bind(r.asset_id, r.id, at, detail),
    // Every approval starts the six-month clock to the next review.
    db.prepare("UPDATE assets SET next_review = date(?, '+6 months') WHERE id = ?").bind(at, r.asset_id),
  ]);
}

export async function assertOpen(db: D1Database, r: RulingRow) {
  if (await hasSignature(db, r.id)) throw new Refused(`Ruling ${r.id} is already approved`);
  if (await wasReturned(db, r.id)) throw new Refused(`Ruling ${r.id} was returned; a new draft must replace it`);
  // A replaced draft must never be decided: approving it would publish it over the newer draft or ruling.
  if (await db.prepare("SELECT 1 FROM rulings WHERE supersedes = ? LIMIT 1").bind(r.id).first())
    throw new Refused("This draft has been replaced by a newer draft. Open the token's newest draft instead.");
  const newer = await db.prepare(
    `SELECT 1 FROM rulings n JOIN signatures s ON s.ruling_id = n.id AND s.role IN ('approved', 'standing')
     WHERE n.asset_id = ? AND n.id != ? AND n.created_at > ?
       AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = n.id AND e.type = 'Return') LIMIT 1`,
  ).bind(r.asset_id, r.id, r.created_at).first();
  if (newer) throw new Refused("A newer ruling of this token is already approved, so this older draft can no longer be decided.");
  const pending = await db.prepare(
    `SELECT 1 FROM questions WHERE answer IS NOT NULL AND applied = 0
       AND (ruling_id = ? OR (ruling_id IS NULL AND asset_id = ?)) AND answered_at > ? LIMIT 1`,
  ).bind(r.id, r.asset_id, r.created_at).first();
  if (pending)
    throw new Refused("You answered a question on this token after this draft was written. The AI Analyst will redraft it on its next run; decide on the new draft.");
}

/** A question with finished answers stands in for the token's draft: it is decided there, or it would be left without a token. */
async function assertNotAsked(db: D1Database, assetId: string) {
  if (await db.prepare("SELECT 1 FROM question_drafts d JOIN questions q ON q.id = d.question_id WHERE d.asset_id = ? AND q.answer IS NULL LIMIT 1").bind(assetId).first())
    throw new Refused("A question on this token is waiting with finished answers. Decide it there: your choice becomes the ruling.");
}

/** The Scholar approves a draft. Writes a signature and an event; the ruling row is never edited. */
export async function approve(db: D1Database, rulingId: string, by: string): Promise<void> {
  const r = await getRuling(db, rulingId);
  await assertOpen(db, r);
  await assertNotAsked(db, r.asset_id);
  await sign(db, r, "approved", by, `Approved by ${by}`);
}

/**
 * Approves several drafts at once ("Approve all matching") in two database calls, however many there are,
 * because the free plan allows only 50 queries per request. Drafts that are no longer open, or that have an
 * answer waiting that came after them, are skipped. Returns the ids approved.
 */
export async function approveMany(db: D1Database, ids: string[], by: string): Promise<string[]> {
  if (ids.length === 0) return [];
  const { results } = await db.prepare(
    `SELECT r.id, r.asset_id FROM rulings r WHERE r.id IN (SELECT value FROM json_each(?1))
       AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = r.id AND s.role IN ('approved', 'standing'))
       AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')
       AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.answer IS NOT NULL AND q.applied = 0
             AND (q.ruling_id = r.id OR (q.ruling_id IS NULL AND q.asset_id = r.asset_id)) AND q.answered_at > r.created_at)`,
  ).bind(JSON.stringify(ids)).all<{ id: string; asset_id: string }>();
  if (results.length === 0) return [];
  const at = now();
  await db.batch(results.flatMap((r) => [
    db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', ?, ?)").bind(r.id, by, at),
    db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES (?, ?, 'Approval', ?, ?)").bind(r.asset_id, r.id, at, `Approved by ${by}`),
    db.prepare("UPDATE assets SET next_review = date(?, '+6 months') WHERE id = ?").bind(at, r.asset_id),
  ]));
  return results.map((r) => r.id);
}

/** The Scholar sends a draft back. The note is required: it tells the analyst what to fix. */
export async function returnWithNote(db: D1Database, rulingId: string, note: string): Promise<void> {
  if (!note?.trim()) throw new Refused("A return needs a note");
  const r = await getRuling(db, rulingId);
  await assertOpen(db, r);
  await assertNotAsked(db, r.asset_id);
  const at = now();
  // The note also reaches the AI Analyst as an answered question, so it redrafts the token first on its next run.
  await db.batch([
    db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES (?, ?, 'Return', ?, ?)").bind(r.asset_id, r.id, at, note.trim()),
    db.prepare(`INSERT INTO questions (id, asset_id, ruling_id, question, answer, answered_at, applied)
      VALUES (?, ?, ?, 'Returned by the Scholar: redraft this token following the answer.', ?, ?, 0)`)
      .bind(crypto.randomUUID(), r.asset_id, r.id, note.trim(), at),
  ]);
}

/**
 * The Scholar withdraws a published ruling, with a note. It stops being public at once; the token's
 * previous approved ruling, if any, applies again. Recorded like a return, so every query treats it alike.
 */
export async function withdraw(db: D1Database, rulingId: string, note: string): Promise<void> {
  if (!note?.trim()) throw new Refused("A withdrawal needs a note");
  const r = await getRuling(db, rulingId);
  if (!(await isPublic(db, r.id))) throw new Refused(`Ruling ${r.id} is not published, so it cannot be withdrawn`);
  await db
    .prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES (?, ?, 'Return', ?, ?)")
    .bind(r.asset_id, r.id, now(), `Withdrawn: ${note.trim()}`)
    .run();
}

/** A draft (alias r) that still waits for the Scholar on To do. */
export const WAITING_DRAFT = `NOT EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = r.id AND s.role IN ('approved', 'standing'))
  AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')
  AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.supersedes = r.id)
  AND NOT EXISTS (SELECT 1 FROM rulings n JOIN signatures s ON s.ruling_id = n.id AND s.role IN ('approved', 'standing')
    WHERE n.asset_id = r.asset_id AND n.created_at > r.created_at)`;

/**
 * The Scholar reopens a published ruling with an instruction. The instruction is stored as an answered
 * question, so the AI Analyst picks it up first on its next run, redrafts the token following it and cites it.
 * With `withdrawNow` the ruling also stops being public at once (as a withdrawal); otherwise it stays public
 * until the new ruling is approved.
 */
export async function reopen(db: D1Database, rulingId: string, note: string, withdrawNow: boolean): Promise<void> {
  const text = note?.trim();
  if (!text) throw new Refused("Reopening needs a note: what should the AI Analyst change or check?");
  const r = await getRuling(db, rulingId);
  if (!(await isPublic(db, r.id))) throw new Refused(`Ruling ${r.id} is not published, so it cannot be reopened`);
  // Reopening now would put a second instruction against a draft that already answers the first.
  if (await db.prepare(`SELECT 1 FROM rulings r WHERE r.asset_id = ? AND r.id != ? AND ${WAITING_DRAFT} LIMIT 1`).bind(r.asset_id, r.id).first())
    throw new Refused("A new draft of this token is already waiting. Decide it in the Inbox: approve it, or return it with your note.");
  await assertNotAsked(db, r.asset_id);
  const at = now();
  await db.batch([
    ...(withdrawNow
      ? [db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES (?, ?, 'Return', ?, ?)").bind(r.asset_id, r.id, at, `Withdrawn: ${text}`)]
      : []),
    db.prepare(`INSERT INTO questions (id, asset_id, ruling_id, question, answer, answered_at, applied)
      VALUES (?, ?, ?, 'Reopened by the Scholar: redraft this token following the answer.', ?, ?, 0)`)
      .bind(crypto.randomUUID(), r.asset_id, r.id, text, at),
  ]);
}

/**
 * The ruling a re-review confirms: the approved one it replaces. It may replace it by way of drafts that the Checker
 * returned, if each of them already gave the same result. Any other history (a draft that gave another result, one
 * returned by the Scholar, a withdrawn ruling) is his to decide.
 */
async function confirmedBy(db: D1Database, r: RulingRow): Promise<RulingRow> {
  let at = r;
  for (let i = 0; i < 6 && at.supersedes; i++) {
    at = await getRuling(db, at.supersedes);
    if (await isPublic(db, at.id)) return at;
    const byChecker = await db.prepare("SELECT 1 FROM draft_checks WHERE ruling_id = ? AND verdict = 'returned'").bind(at.id).first();
    if (!byChecker || at.status !== r.status || at.code !== r.code) break;
  }
  throw new Refused("Standing approval needs an earlier approved ruling");
}

/** The re-review could be confirmed, but its public text is new: it is confirmed as soon as the Checker passes it. */
export class AwaitsChecker extends Refused {}

/**
 * Confirms an unchanged re-review under the Scholar's standing approval.
 * Refuses anything that must reach the Scholar: a changed status, code or answer, an open question,
 * Low confidence, D1, a Scholar item, an unstructured import, no approved earlier ruling, or a redraft
 * that answers the Scholar's own return or reopen note. Since 25 December 2026 also a changed address, original,
 * company or metal; and a changed public text waits for the Checker's pass first (AwaitsChecker).
 * Called for every re-review draft the AI Analyst submits, and again when the Checker passes one.
 */
export async function standingConfirm(db: D1Database, rulingId: string): Promise<void> {
  const r = await getRuling(db, rulingId);
  await assertOpen(db, r);
  const prev = await confirmedBy(db, r);
  if (prev.status !== r.status) throw new Refused(`The status changed (${prev.status} to ${r.status})`);
  if (prev.code !== r.code) throw new Refused(`The code changed (${prev.code} to ${r.code})`);
  if (r.code === "D1") throw new Refused("A D1 result always goes to the Scholar");
  if (r.confidence === "Low") throw new Refused("Low confidence always goes to the Scholar");
  if (r.send_to_scholar) throw new Refused("This ruling is marked for the Scholar");
  if (!r.checks_structured) throw new Refused("The ruling has no structured checks to compare");
  const open = await db
    .prepare("SELECT 1 FROM questions WHERE (ruling_id = ? OR (asset_id = ? AND ruling_id IS NULL)) AND answer IS NULL")
    .bind(r.id, r.asset_id)
    .first();
  if (open) throw new Refused("There is an open question for the Scholar");
  // A redraft that answers the Scholar's own return or reopen note always goes back to him.
  const instructed = await db.prepare(
    `SELECT 1 FROM questions WHERE asset_id = ? AND answer IS NOT NULL AND answered_at > ?
       AND (question LIKE 'Returned by the Scholar%' OR question LIKE 'Reopened by the Scholar%') LIMIT 1`,
  ).bind(r.asset_id, prev.created_at).first();
  if (instructed) throw new Refused("This redraft answers your return or reopen note, so you decide it");

  const checksOf = async (id: string) =>
    (await db.prepare("SELECT check_id, answer, source_url FROM ruling_checks WHERE ruling_id = ?").bind(id)
      .all<{ check_id: string; answer: Answer; source_url: string | null }>()).results;
  const [before, now_] = [await checksOf(prev.id), await checksOf(r.id)];
  const diff = compare(
    { status: prev.status, code: prev.code, checksStructured: !!prev.checks_structured, rewardRulings: [],
      checks: before.map((c) => ({ checkId: c.check_id, answer: c.answer, sourceUrl: c.source_url })) },
    { answers: Object.fromEntries(now_.map((c) => [c.check_id, c.answer])),
      outcome: { status: r.status, code: r.code, decidingCheckId: r.deciding_check, sendToScholar: false, useConditions: [], rewardRulings: [] } },
  );
  if (diff.needsScholar)
    throw new Refused(`Answers changed since the earlier ruling: ${diff.changes.map((c) => `${c.checkId} ${c.from} to ${c.to}`).join(", ") || "earlier ruling has no structured checks"}`);
  const record = (await recordChanges(db, [r.id])).get(r.id);
  if (record?.facts.length) throw new Refused(`Published facts changed: ${record.facts.join(" ")}`);
  if (record?.text && !(await db.prepare("SELECT 1 FROM draft_checks WHERE ruling_id = ? AND verdict = 'passed'").bind(r.id).first()))
    throw new AwaitsChecker("Nothing changed but the public text: it is confirmed once the Checker has passed it");
  await sign(db, r, "standing", "Standing approval", record?.text
    ? "Confirmed under standing approval: same ruling, new text passed by the Checker" : "Confirmed under standing approval: no change");
}
