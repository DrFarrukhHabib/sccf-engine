/**
 * Questions with finished answers (agreed with the Scholar on 20 December 2026). The AI Analyst sends, with a question,
 * a complete ruling for each answer he can choose. The engine derives each result itself and keeps it with the exact
 * text users would read. Choosing an answer stores and approves that ruling in one step, so nothing is redrafted,
 * rechecked or approved a second time, and what is published is what he read.
 */
import type { Answer, Code } from "../db/types";
import { Refused, WAITING_DRAFT } from "./approve";
import { draftContext, evaluateDraft, linkCopy, storeDraft, type DraftBody } from "./draft";

export const MAX_ANSWERS = 3;

/** True for a token (SQL expression `asset`) whose question with finished answers still waits: the question stands in for a draft. */
export const FINISHED_OPEN = (asset: string) => `EXISTS (SELECT 1 FROM question_drafts fd JOIN questions fq ON fq.id = fd.question_id
  WHERE fd.asset_id = ${asset} AND fq.answer IS NULL)`;

export const finishedQuestion = async (db: D1Database, assetId: string) =>
  (await db.prepare("SELECT q.id FROM question_drafts d JOIN questions q ON q.id = d.question_id WHERE d.asset_id = ? AND q.answer IS NULL LIMIT 1")
    .bind(assetId).first<{ id: string }>())?.id ?? null;

/** One answer as the AI Analyst sends it: what it changes in the shared draft, and its own text. */
export interface AnswerInput {
  label?: string; section?: string; answers?: Record<string, Answer>; codes?: Record<string, Code>;
  evidence?: DraftBody["evidence"]; rewards?: DraftBody["rewards"]; feature?: DraftBody["feature"];
  underlyingAssetId?: string; company?: DraftBody["company"]; metal?: string;
  publicFields?: { what?: string; why?: string; how?: string; know?: string }; reasoning?: string;
}

/** One finished answer as kept and shown. */
export interface FinishedAnswer {
  label: string; change: AnswerInput; status: string; code: string; decidingCheck: string | null;
  what: string; why: string; how: string; know: string | null; usageLine: string;
}

const sectionOf = (checkId: string) => checkId.split("-")[0];

/** The full draft for one answer: the shared part, with what the answer changes. What he decides cites his own answer. */
function fullDraft(shared: DraftBody, a: AnswerInput, questionId: string): DraftBody {
  const section = a.section ?? shared.section;
  // An answer may rule the token through another table: the first table's answers are then left out.
  const keep = ([id]: [string, unknown]) => section === shared.section || [section, "ZERO"].includes(sectionOf(id));
  const mine: NonNullable<DraftBody["evidence"]> = Object.fromEntries(Object.keys(a.answers ?? {}).map((id) =>
    [id, { evidence: `The Shariah Scholar's answer: ${a.label}`, sourceUrl: `scholar-answer:${questionId}` }]));
  return {
    ...shared, section,
    answers: { ...Object.fromEntries(Object.entries(shared.answers ?? {}).filter(keep)), ...a.answers },
    evidence: { ...Object.fromEntries(Object.entries(shared.evidence ?? {}).filter(keep)), ...a.evidence, ...mine },
    ...(shared.codes || a.codes ? { codes: { ...shared.codes, ...a.codes } } : {}),
    ...(a.rewards ? { rewards: a.rewards } : {}), ...(a.feature ? { feature: a.feature } : {}),
    ...(a.underlyingAssetId ? { underlyingAssetId: a.underlyingAssetId } : {}), ...(a.company ? { company: a.company } : {}), ...(a.metal ? { metal: a.metal } : {}),
    publicFields: { ...shared.publicFields, ...a.publicFields } as DraftBody["publicFields"],
    briefing: { ...shared.briefing, reasoning: a.reasoning ?? "" },
  };
}

/** Checks every answer as a full draft and returns the statement that keeps them with the question. Throws Refused or Conflict. */
export async function prepareAnswers(db: D1Database, questionId: string, assetId: string, draft: unknown, options: unknown, now = new Date().toISOString()) {
  if (!draft || typeof draft !== "object" || Array.isArray(draft))
    throw new Refused("draft is required: everything the answers share, as in POST /drafts ({section, answers, evidence, confidence, briefing, networks, publicFields.what, …})");
  if (!Array.isArray(options) || options.length < 2 || options.length > MAX_ANSWERS || options.some((o) => !o || typeof o !== "object"))
    throw new Refused(`options is required: two or ${MAX_ANSWERS} finished answers, each {label, answers, publicFields: {why, how}, reasoning}`);
  const shared = { ...(draft as DraftBody), assetId };
  const ctx = await draftContext(db, shared);
  const finished: FinishedAnswer[] = [];
  for (const [i, o] of (options as AnswerInput[]).entries()) {
    const label = typeof o.label === "string" ? o.label.trim() : "";
    const at = `Option ${i + 1}${label ? ` ("${label}")` : ""}`;
    if (!label || label.length > 160) throw new Refused(`${at}: label is required, the answer in plain words, at most 160 characters`);
    if (finished.some((f) => f.label === label)) throw new Refused(`${at}: two options have the same label`);
    if (!o.answers || typeof o.answers !== "object" || Array.isArray(o.answers) || !Object.keys(o.answers).length)
      throw new Refused(`${at}: answers is required: how this choice answers the rulebook question in doubt, {checkId: yes | no | not_found}`);
    for (const k of ["why", "how"] as const)
      if (typeof o.publicFields?.[k] !== "string" || !o.publicFields[k]!.trim()) throw new Refused(`${at}: publicFields.${k} is required: its own finished text for users`);
    const body = fullDraft(shared, { ...o, label }, questionId);
    let ev;
    try { ev = await evaluateDraft(db, ctx, body, now, questionId); }
    catch (e) { if (e instanceof Refused) throw new Refused(`${at}: ${e.message}`); throw e; }
    const p = body.publicFields;
    finished.push({ label, change: { ...o, label }, status: ev.outcome.status, code: ev.outcome.code, decidingCheck: ev.outcome.decidingCheckId,
      what: p.what, why: p.why!, how: p.how!, know: p.know?.trim() || null, usageLine: ev.card.usageLine });
  }
  const known = new Set(Object.values(ctx.catalog.sections).flat().map((x) => x.id));
  for (const f of finished) for (const id of Object.keys(f.change.answers!)) if (!known.has(id)) throw new Refused(`"${f.label}": ${id} is not a question in the rulebook`);
  return {
    finished,
    statement: db.prepare("INSERT INTO question_drafts (question_id, asset_id, body, options, at) VALUES (?, ?, ?, ?, ?)")
      .bind(questionId, assetId, JSON.stringify({ ...shared, supersedes: ctx.supersedes }), JSON.stringify(finished), now),
  };
}

/** The Scholar chooses a finished answer: its ruling is stored and approved at once, with the text he read. Returns the ruling id. */
export async function chooseAnswer(db: D1Database, questionId: string, index: number, by: string, now = new Date().toISOString()): Promise<string> {
  const q = await db.prepare(`SELECT q.asset_id, q.created_at, q.answer, d.body, d.options FROM questions q JOIN question_drafts d ON d.question_id = q.id WHERE q.id = ?`)
    .bind(questionId).first<{ asset_id: string; created_at: string; answer: string | null; body: string; options: string }>();
  if (!q) throw new Refused("This question has no finished answers: write your answer instead");
  if (q.answer !== null) throw new Refused("This question has already been answered");
  const chosen = (JSON.parse(q.options) as FinishedAnswer[])[index];
  if (!chosen) throw new Refused("Choose one of the answers shown");
  const shared = JSON.parse(q.body) as DraftBody;

  // Nothing newer may be overwritten: a ruling approved, or an instruction given, after the question was asked.
  const newer = await db.prepare(
    `SELECT (SELECT 1 FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND s.role IN ('approved', 'standing') WHERE r.asset_id = ?1 AND s.at > ?2 LIMIT 1) AS ruled,
       (SELECT 1 FROM questions x WHERE x.asset_id = ?1 AND x.id != ?3 AND x.answer IS NOT NULL AND x.applied = 0 AND x.answered_at > ?2 LIMIT 1) AS told,
       (SELECT r.id FROM rulings r WHERE r.asset_id = ?1 AND ${WAITING_DRAFT} ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1) AS open`,
  ).bind(q.asset_id, q.created_at, questionId).first<{ ruled: number | null; told: number | null; open: string | null }>();
  if (newer?.ruled) throw new Refused("A ruling of this token was approved after this question was asked. Send the question back with a note, so it is prepared again.");
  if (newer?.told) throw new Refused("You gave another instruction on this token after this question was asked. The AI Analyst will follow it on its next run.");

  const ctx = await draftContext(db, { assetId: q.asset_id, supersedes: newer?.open ?? shared.supersedes });
  const body = fullDraft(shared, chosen.change, questionId);
  const ev = await evaluateDraft(db, ctx, body, now, questionId);
  // The rulebook, or the original a copy follows, may have changed since he was asked.
  if (ev.outcome.status !== chosen.status || ev.outcome.code !== chosen.code)
    throw new Refused(`This answer now gives ${ev.outcome.status} (${ev.outcome.code}), not ${chosen.status} (${chosen.code}) as shown. Nothing was published. Send the question back with a note, so it is prepared again.`);

  // The ruling takes the question's id, so a double click can never publish twice.
  try {
    await db.batch([
      ...storeDraft(db, ctx, body, ev, questionId, now),
      db.prepare(`UPDATE questions SET answer = ?1, answered_at = ?2, applied = 1 WHERE answer IS NULL AND (id = ?3 OR asset_id = ?4)`).bind(chosen.label, now, questionId, q.asset_id),
      db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', ?, ?)").bind(questionId, by, now),
      db.prepare("INSERT INTO events (asset_id, ruling_id, type, at, detail) VALUES (?, ?, 'Approval', ?, ?)").bind(q.asset_id, questionId, now, `Approved by ${by}, by choosing the answer: ${chosen.label}`),
      db.prepare("UPDATE assets SET next_review = date(?, '+6 months') WHERE id = ?").bind(now, q.asset_id),
    ]);
  } catch (e) {
    if (/UNIQUE|PRIMARY KEY/i.test((e as Error).message)) throw new Refused("This question has already been answered");
    throw e;
  }
  await linkCopy(db, body);
  return questionId;
}
