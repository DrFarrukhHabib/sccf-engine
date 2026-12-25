import { Hono } from "hono";
import playbook from "../../docs/checker-playbook.md";
import type { Bindings } from "../index";
import { sameKey } from "./analyst";
import { Refused } from "../review/approve";
import { CHECK_BATCH, copyForCheck, draftForCheck, questionForCheck, recordCheck, recordCopyCheck, recordQuestionCheck, uncheckedCopies, uncheckedCount, uncheckedDrafts, uncheckedQuestions } from "../review/checker";
import { loadCatalog } from "../catalog/load";
import { STANDING } from "../rulebook";

/**
 * The Checker's door. Separate from /analyst, so that its calls are never counted as the AI Analyst checking in and it
 * has no way to submit a draft. Same key: both tasks run in the same protected environment.
 */
export const checker = new Hono<{ Bindings: Bindings }>();

checker.use("*", async (c, next) => {
  const given = c.req.header("Authorization")?.replace(/^Bearer /, "") ?? "";
  if (!c.env.ANALYST_KEY || !(await sameKey(given, c.env.ANALYST_KEY))) return c.json({ error: "Unauthorized" }, 401);
  await next();
  c.header("Cache-Control", "no-store");
});

/** The Checker's instructions, as deployed. Behind the key, so the repository need not be public. */
checker.get("/playbook", (c) => c.text(playbook));

/** What is not yet checked, oldest first: questions, then drafts (up to 40 together), and copies (up to 15). `total` counts everything. */
checker.get("/queue", async (c) => {
  const db = c.env.DB;
  const questions = await uncheckedQuestions(db);
  return c.json({ total: (await uncheckedCount(db)).n, questions, drafts: await uncheckedDrafts(db, CHECK_BATCH - questions.length), copies: await uncheckedCopies(db) });
});

/** One draft in full: answers with their sources, briefing, public text, addresses, the Scholar's latest instruction. */
checker.get("/drafts/:id", async (c) => {
  const d = await draftForCheck(c.env.DB, c.req.param("id"));
  return d ? c.json(d) : c.json({ error: "No such draft" }, 404);
});

/** The criteria tables, to confirm that the answers fit the questions. */
/** The Scholar's standing decisions: read at the start of every run. A draft that follows one is right, even where a source alone might suggest otherwise. */
checker.get("/decisions", (c) => c.json({ decisions: STANDING }));

checker.get("/catalog", async (c) => {
  const catalog = await loadCatalog(c.env.DB, "1.0");
  const wanted = c.req.query("section")?.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  return c.json({ version: catalog.version, sections: Object.fromEntries(Object.entries(catalog.sections).filter(([k]) => !wanted || wanted.includes(k))
    .map(([k, checks]) => [k, checks.map(({ id, question, ifYes, ifNotFound, judgment }) => ({ id, question, ifYes, ifNotFound, judgment }))])) });
});

/** One question with its background, the research it shares, and each finished answer. */
checker.get("/questions/:id", async (c) => {
  const q = await questionForCheck(c.env.DB, c.req.param("id"));
  return q ? c.json(q) : c.json({ error: "No such question" }, 404);
});

/** One copy check in full. */
checker.get("/copies/:id", async (c) => {
  const k = await copyForCheck(c.env.DB, c.req.param("id"));
  return k ? c.json(k) : c.json({ error: "No such copy check" }, 404);
});

for (const [path, record] of [["/drafts/:id", recordCheck], ["/questions/:id", recordQuestionCheck], ["/copies/:id", recordCopyCheck]] as const)
  checker.post(path, async (c) => {
    let body: Record<string, unknown>;
    try { body = await c.req.json(); } catch { return c.json({ error: "Send a JSON body" }, 422); }
    if (!body || typeof body !== "object") return c.json({ error: "Send a JSON body" }, 422);
    try { return c.json(await record(c.env.DB, c.req.param("id")!, body), 201); }
    catch (e) { if (e instanceof Refused) return c.json({ error: e.message }, 422); throw e; }
  });
