import { Hono } from "hono";
import type { Bindings } from "../index";
import { sameKey } from "./analyst";
import { Refused } from "../review/approve";
import { draftForCheck, recordCheck, uncheckedCount, uncheckedDrafts } from "../review/checker";
import { loadCatalog } from "../catalog/load";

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

/** Drafts not yet checked, oldest first, up to 25; `total` counts all of them. */
checker.get("/queue", async (c) => c.json({ total: (await uncheckedCount(c.env.DB)).n, drafts: await uncheckedDrafts(c.env.DB) }));

/** One draft in full: answers with their sources, briefing, public text, addresses, the Scholar's latest instruction. */
checker.get("/drafts/:id", async (c) => {
  const d = await draftForCheck(c.env.DB, c.req.param("id"));
  return d ? c.json(d) : c.json({ error: "No such draft" }, 404);
});

/** The criteria tables, to confirm that the answers fit the questions. */
checker.get("/catalog", async (c) => {
  const catalog = await loadCatalog(c.env.DB, "1.0");
  const wanted = c.req.query("section")?.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  return c.json({ version: catalog.version, sections: Object.fromEntries(Object.entries(catalog.sections).filter(([k]) => !wanted || wanted.includes(k))
    .map(([k, checks]) => [k, checks.map(({ id, question, ifYes, ifNotFound, judgment }) => ({ id, question, ifYes, ifNotFound, judgment }))])) });
});

checker.post("/drafts/:id", async (c) => {
  let body: Record<string, unknown>;
  try { body = await c.req.json(); } catch { return c.json({ error: "Send a JSON body" }, 422); }
  if (!body || typeof body !== "object") return c.json({ error: "Send a JSON body" }, 422);
  try { return c.json(await recordCheck(c.env.DB, c.req.param("id"), body), 201); }
  catch (e) { if (e instanceof Refused) return c.json({ error: e.message }, 422); throw e; }
});
