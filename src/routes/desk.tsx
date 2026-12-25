import { asShown, latestHealth, runHealth, saveHealth } from "../health";
import { sendAlert } from "../alert";
import { Hono } from "hono";
import { certsProvider, verifyAccess, type AccessConfig, type KeyProvider } from "../auth/access";
import { hashKey, newKey } from "../auth/keys";
import type { Answer } from "../db/types";
import { approve, approveMany, isPublic, Refused, reopen, returnWithNote, WAITING_DRAFT, withdraw } from "../review/approve";
import { compare } from "../review/compare";
import { recordChanges } from "../review/published";
import { chooseAnswer, FINISHED_OPEN } from "../review/answers";
import type { Bindings } from "../index";
import { fastLane, freezeWave, waveProgress } from "../waves";
import { weeklyReport } from "../report";
import { type InboxDraft, type InboxItem, InboxPage, SystemPage, TokenPage, TokensPage, CardPage, CopiesPage, KeysPage, NetworksPage, QualityPage, QuestionsPage, QueuePage, RulebookPage, RulesPage, RulingPage } from "../views/pages";
import { loadCatalog } from "../catalog/load";
import { decideQuality, qualityView, runQuality } from "../quality";
import { chainIdFor } from "../chains";
import { approveSuggested, decidedChecks, decideCopy, waitingChecks, type Decision } from "../copies";
import { decideLink, pendingLinks } from "../wraplinks";
import { correctDetails, detailHistory } from "../details";
import { tokenList, tokenStory } from "../tokens";
import { dubaiTime, nextAnalystRun } from "../schedule";

export interface DeskOptions {
  config?: (env: Bindings) => AccessConfig;
  keys?: KeyProvider;
}

const envConfig = (env: Bindings): AccessConfig => ({
  teamDomain: env.ACCESS_TEAM_DOMAIN ?? "", aud: env.ACCESS_AUD ?? "", email: env.DESK_EMAIL ?? "",
});

const OPEN = WAITING_DRAFT;
const UNANSWERED = `(SELECT COUNT(*) FROM questions q WHERE q.answer IS NULL AND (q.asset_id = r.asset_id OR q.ruling_id = r.id))`;
/** The newest answer the AI Analyst has not acted on yet, given after this draft was written (the draft is then out of date). */
const PENDING_WHERE = `q.answer IS NOT NULL AND q.applied = 0
  AND (q.ruling_id = r.id OR (q.ruling_id IS NULL AND q.asset_id = r.asset_id)) AND q.answered_at > r.created_at`;
const PENDING_COLS = `(SELECT q.answered_at FROM questions q WHERE ${PENDING_WHERE} ORDER BY q.answered_at DESC LIMIT 1) AS pending_at,
  (SELECT q.answer FROM questions q WHERE ${PENDING_WHERE} ORDER BY q.answered_at DESC LIMIT 1) AS pending_answer`;
/** The token's published ruling (the one an open draft would replace): its newest approved ruling that was not withdrawn. */
const PUBLISHED = (col: string) => `(SELECT p.${col} FROM rulings p JOIN signatures ps ON ps.ruling_id = p.id AND ps.role IN ('approved','standing')
  WHERE p.asset_id = r.asset_id AND p.id != r.id AND NOT EXISTS (SELECT 1 FROM events pe WHERE pe.ruling_id = p.id AND pe.type = 'Return')
  ORDER BY ps.at DESC LIMIT 1)`;
const PUBLISHED_COLS = `${PUBLISHED("status")} AS pub_status, ${PUBLISHED("code")} AS pub_code`;
/**
 * Drafts the Scholar may approve in one click: same status and code as the old system, High confidence, not marked
 * for the Scholar by the engine or as a judgment call by the AI Analyst, no open question, no answer waiting, no published ruling that says
 * otherwise, and passed by the Checker.
 */
const MATCHING = `${OPEN} AND r.confidence = 'High' AND a.old_status = r.status AND a.old_code = r.code AND r.send_to_scholar = 0 AND ${UNANSWERED} = 0
  AND COALESCE(CASE WHEN json_valid(r.briefing) THEN json_extract(r.briefing, '$.otherSide.serious') END, 0) = 0
  AND NOT EXISTS (SELECT 1 FROM questions q WHERE ${PENDING_WHERE})
  AND EXISTS (SELECT 1 FROM draft_checks d WHERE d.ruling_id = r.id AND d.verdict = 'passed')
  AND COALESCE(${PUBLISHED("status")}, r.status) = r.status AND COALESCE(${PUBLISHED("code")}, r.code) = r.code`;
/** The matching drafts, without those that change a published address, original, company or metal: he looks at each of these. */
async function matchingDrafts(db: D1Database): Promise<{ id: string; name: string }[]> {
  const { results } = await db.prepare(`SELECT r.id, a.name FROM rulings r JOIN assets a ON a.id = r.asset_id WHERE ${MATCHING} ORDER BY a.name`).all<{ id: string; name: string }>();
  const changes = await recordChanges(db, results.map((r) => r.id));
  return results.filter((r) => !changes.get(r.id)?.facts.length);
}
/** The Checker's verdict on a draft, for the desk. */
const CHECK_COLS = `(SELECT d.verdict FROM draft_checks d WHERE d.ruling_id = r.id) AS check_verdict,
  (SELECT d.summary FROM draft_checks d WHERE d.ruling_id = r.id) AS check_summary, (SELECT d.problems FROM draft_checks d WHERE d.ruling_id = r.id) AS check_problems,
  (SELECT d.at FROM draft_checks d WHERE d.ruling_id = r.id) AS check_at`;
/** An open question shows the Checker's concern about the token's current draft, so he sees it before he answers. */
const OPEN_QUESTIONS = `SELECT q.id, q.asset_id, a.name AS asset_name, a.ticker AS asset_ticker, a.coingecko_id, q.question, q.context, q.options_json AS options, q.created_at,
    (SELECT d.options FROM question_drafts d WHERE d.question_id = q.id) AS finished,
    (SELECT k.verdict FROM question_checks k WHERE k.question_id = q.id) AS own_verdict, (SELECT k.summary FROM question_checks k WHERE k.question_id = q.id) AS own_summary,
    (SELECT k.problems FROM question_checks k WHERE k.question_id = q.id) AS own_problems,
    (SELECT d.summary FROM draft_checks d WHERE d.asset_id = q.asset_id AND d.verdict = 'attention'
       AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.supersedes = d.ruling_id) AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.ruling_id = d.ruling_id)
     ORDER BY d.at DESC LIMIT 1) AS check_summary
  FROM questions q LEFT JOIN assets a ON a.id = q.asset_id WHERE q.answer IS NULL
    AND NOT EXISTS (SELECT 1 FROM questions m WHERE m.answer IS NULL AND m.asset_id = q.asset_id AND (m.created_at > q.created_at OR (m.created_at = q.created_at AND m.rowid > q.rowid)))`;

export function createDesk(opts: DeskOptions = {}) {
  const desk = new Hono<{ Bindings: Bindings; Variables: { scholar: string } }>();

  // No other website may show the desk inside its own page, where a hidden button could be pressed by mistake.
  desk.use("*", async (c, next) => {
    await next();
    c.header("X-Frame-Options", "DENY");
    c.header("Content-Security-Policy", "frame-ancestors 'none'");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "same-origin");
  });

  desk.use("*", async (c, next) => {
    const cfg = (opts.config ?? envConfig)(c.env);
    const email = await verifyAccess(c.req.header("Cf-Access-Jwt-Assertion"), cfg, opts.keys ?? certsProvider(cfg.teamDomain));
    if (!email) return c.text("Forbidden", 403);
    if (c.req.method !== "GET" && c.req.header("Origin") !== new URL(c.req.url).origin) return c.text("Forbidden", 403);
    c.set("scholar", email);
    await next();
  });

  desk.get("/", (c) => c.redirect("/desk/inbox"));

  // The Inbox: every decision waiting for the Scholar, one at a time. Only what the Checker has passed or flagged;
  // what is still with the AI Analyst or the Checker is counted, not shown.
  desk.get("/inbox", async (c) => {
    const db = c.env.DB;
    const drafts = (await db.prepare(
      `SELECT r.*, a.name, a.ticker, a.old_status, a.old_code, ${UNANSWERED} AS open_questions, ${PENDING_COLS}, ${PUBLISHED_COLS}, ${CHECK_COLS}
       FROM rulings r JOIN assets a ON a.id = r.asset_id WHERE ${OPEN} AND NOT ${FINISHED_OPEN("r.asset_id")} ORDER BY r.send_to_scholar DESC, r.created_at`,
    ).all<Record<string, any>>()).results.filter((r) => !r.pending_at && r.check_verdict && !r.open_questions);
    const questions = (await db.prepare(`${OPEN_QUESTIONS} ORDER BY q.created_at`).all<Record<string, any>>()).results.filter((q) => !(q.finished && !q.own_verdict));
    const allCopies = await waitingChecks(db), copies = allCopies.filter((k) => k.check_verdict);
    const rules = (await db.prepare("SELECT * FROM rule_proposals WHERE decision IS NULL ORDER BY id").all<Record<string, any>>()).results;
    const links = await pendingLinks(db);
    const quality = await qualityView(db);
    const base = (r: Record<string, any>) => r.pub_status ?? r.old_status;
    const items: InboxItem[] = [
      ...questions.map((q) => ({ key: `q:${q.id}`, kind: "question" as const, name: q.asset_name ?? "General question", ticker: q.asset_ticker ?? "?", row: q })),
      ...[...drafts.filter((r) => base(r) !== r.status), ...drafts.filter((r) => base(r) === r.status)]
        .map((r) => ({ key: `d:${r.id}`, kind: "draft" as const, name: r.name, ticker: r.ticker, row: r })),
      ...copies.map((k) => ({ key: `c:${k.id}`, kind: "copy" as const, name: k.name, ticker: k.ticker, row: k })),
      ...links.map((l) => ({ key: `l:${l.id}`, kind: "link" as const, name: l.copy_name, ticker: l.copy_ticker, row: l })),
      ...quality.rows.map((p) => ({ key: `p:${p.id}`, kind: "point" as const, name: p.tokens.map((t: any) => t.name).join(" and "), ticker: p.tokens[0]?.ticker ?? "?", row: p })),
      ...quality.left.map((t) => ({ key: `s:${t.rulingId}`, kind: "spot" as const, name: t.name, ticker: t.ticker, row: t as Record<string, any> })),
      ...rules.map((r) => ({ key: `r:${r.id}`, kind: "rule" as const, name: r.title, ticker: "§", row: r })),
    ];
    const selected = items.find((i) => i.key === c.req.query("item")) ?? items[0] ?? null;
    let draft: InboxDraft | null = null;
    if (selected?.kind === "draft") {
      const r = (await load(db, selected.row.id))!;
      r.changed_facts = (await recordChanges(db, [r.id])).get(r.id)?.facts ?? [];
      const deciding = r.deciding_question ? { question: r.deciding_question as string } : await db.prepare("SELECT question FROM catalog_checks WHERE id = ? AND version = ?")
        .bind(r.deciding_check, r.criteria_version).first<{ question: string }>();
      const publicText = await db.prepare("SELECT what, why, how, know, usage_line FROM public_fields WHERE ruling_id = ?").bind(r.id).first<Record<string, any>>();
      draft = { r, checks: await checksOf(db, r.id), decidingText: deciding?.question ?? null, publicText, networks: [] };
    }
    const tokens = await tokenList(db);
    const matching = await matchingDrafts(db);
    const onTheWay = { checker: tokens.filter((t) => t.stage === "checker").length, copies: allCopies.length - copies.length, analyst: tokens.filter((t) => t.stage === "analyst").length, nextRun: `${dubaiTime(nextAnalystRun())} (Dubai)` };
    return c.html(<InboxPage items={items} selected={selected} draft={draft} matching={matching} onTheWay={onTheWay} health={asShown(await latestHealth(db))} />);
  });

  desk.get("/queue", async (c) => {
    const db = c.env.DB;
    const drafts = await db.prepare(
      `SELECT r.*, a.name, a.ticker, a.old_status, a.old_code, ${UNANSWERED} AS open_questions, ${PENDING_COLS}, ${PUBLISHED_COLS}, ${CHECK_COLS}
       FROM rulings r JOIN assets a ON a.id = r.asset_id WHERE ${OPEN} AND NOT ${FINISHED_OPEN("r.asset_id")} ORDER BY r.send_to_scholar DESC, r.created_at`,
    ).all<Record<string, any>>();
    const returned = await db.prepare(
      `SELECT r.id, a.name, a.ticker, e.detail, e.at AS returned_at FROM rulings r JOIN assets a ON a.id = r.asset_id
       JOIN events e ON e.ruling_id = r.id AND e.type = 'Return'
       WHERE NOT EXISTS (SELECT 1 FROM rulings n WHERE n.supersedes = r.id) AND NOT ${FINISHED_OPEN("r.asset_id")}
       UNION ALL
       SELECT r.id, a.name, a.ticker, q.answer || ' (still public meanwhile)', q.answered_at FROM questions q JOIN rulings r ON r.id = q.ruling_id JOIN assets a ON a.id = r.asset_id
       WHERE q.question LIKE 'Reopened by the Scholar%' AND NOT EXISTS (SELECT 1 FROM rulings n WHERE n.asset_id = r.asset_id AND n.created_at > q.answered_at)
         AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return') AND NOT ${FINISHED_OPEN("r.asset_id")}
       ORDER BY returned_at`,
    ).all();
    const questions = await db.prepare(`${OPEN_QUESTIONS} ORDER BY q.created_at`).all();
    const seenRow = await db.prepare("SELECT value FROM meta WHERE key = 'analyst_seen'").first<{ value: string }>();
    const eligible = await matchingDrafts(db);
    const changes = await recordChanges(db, drafts.results.map((r) => r.id));
    for (const r of drafts.results) r.changed_facts = changes.get(r.id)?.facts ?? [];
    const approved = await db.prepare(
      `SELECT COUNT(DISTINCT r.asset_id) AS n FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND s.role IN ('approved','standing')
       WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')`,
    ).first<{ n: number }>();
    const progress = await waveProgress(db);
    const lane = (await fastLane(db, 50)).length;
    const asked = await db.prepare("SELECT id, text, at FROM requests WHERE type = 'scholar-token' AND status = 'open' ORDER BY at").all();
    return c.html(<QueuePage drafts={drafts.results} returned={returned.results} questions={questions.results}
      approved={approved?.n ?? 0} eligible={eligible.length} progress={progress} fastLane={lane} asked={asked.results}
      analystSeen={seenRow?.value ?? null} health={asShown(await latestHealth(db))}
      alertTest={c.req.query("alert") ? { kind: c.req.query("alert")!, why: c.req.query("why") ?? "" } : null} />);
  });

  // Reruns the daily self-check now and saves it; never sends an alert.
  desk.post("/health/check", async (c) => {
    await saveHealth(c.env.DB, await runHealth(c.env));
    return c.redirect((await c.req.parseBody()).back === "/desk/system" ? "/desk/system" : "/desk/queue", 303);
  });

  // Sends one test email through Brevo so the Scholar can confirm the alert works.
  desk.post("/alert/test", async (c) => {
    const result = await sendAlert(c.env, { subject: "Najm Screener: test alert",
      text: "This is a test of the engine's alert email. If you can read this, alerts will reach you." });
    const [kind, ...rest] = result.split(":");
    const q = new URLSearchParams({ alert: kind, ...(rest.length ? { why: rest.join(":").trim().slice(0, 160) } : {}) });
    return c.redirect(`${(await c.req.parseBody()).back === "/desk/system" ? "/desk/system" : "/desk/queue"}?${q}#health`, 303);
  });

  desk.post("/approve-matching", async (c) => {
    const db = c.env.DB;
    await approveMany(db, (await matchingDrafts(db)).map((r) => r.id), c.get("scholar"));
    return c.redirect((await c.req.parseBody()).back === "/desk/inbox" ? "/desk/inbox" : "/desk/queue#matching", 303);
  });

  const load = async (db: D1Database, id: string) =>
    db.prepare(`SELECT r.*, a.name, a.ticker, a.coingecko_id, a.cmc_id, a.class AS asset_class, a.old_status, a.old_code, a.earlier_status, ${PENDING_COLS}, ${PUBLISHED_COLS}, ${CHECK_COLS}
      FROM rulings r JOIN assets a ON a.id = r.asset_id WHERE r.id = ?`).bind(id).first<Record<string, any>>();
  const checksOf = async (db: D1Database, id: string) =>
    (await db.prepare(
      `SELECT rc.*, COALESCE(rc.question, cc.question) AS question, (rc.question IS NULL AND cc.question IS NOT NULL) AS wording_today FROM ruling_checks rc
       LEFT JOIN catalog_checks cc ON cc.id = rc.check_id AND cc.version = (SELECT criteria_version FROM rulings WHERE id = rc.ruling_id)
       WHERE rc.ruling_id = ? ORDER BY rc.check_id`,
    ).bind(id).all<Record<string, any>>()).results;

  desk.get("/rulings/:id", async (c) => {
    const db = c.env.DB;
    const r = await load(db, c.req.param("id"));
    if (!r) return c.notFound();
    const checks = await checksOf(db, r.id);
    let previous = null, changes = null;
    // An open draft is compared with the token's published ruling, which is what approving it would replace;
    // otherwise (no published ruling, or a ruling already decided) with the ruling it replaced.
    const open_ = !!(await db.prepare(`SELECT 1 FROM rulings r WHERE r.id = ? AND ${OPEN}`).bind(r.id).first());
    // A ruling already decided keeps its comparison with the old system.
    if (!open_) r.pub_status = r.pub_code = null;
    else r.changed_facts = (await recordChanges(db, [r.id])).get(r.id)?.facts ?? [];
    const published = open_ ? await db.prepare(
      `SELECT r.id FROM rulings r JOIN signatures s ON s.ruling_id = r.id AND s.role IN ('approved','standing')
       WHERE r.asset_id = ? AND r.id != ? AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ruling_id = r.id AND e.type = 'Return')
       ORDER BY s.at DESC LIMIT 1`,
    ).bind(r.asset_id, r.id).first<{ id: string }>() : null;
    const baseId = published?.id ?? r.supersedes;
    const basePublished = !!published;
    if (baseId) {
      previous = await load(db, baseId);
      if (previous) {
        const before = await checksOf(db, previous.id);
        changes = compare(
          { status: previous.status, code: previous.code, checksStructured: !!previous.checks_structured, rewardRulings: [],
            checks: before.map((x) => ({ checkId: x.check_id, answer: x.answer as Answer, sourceUrl: x.source_url })) },
          { answers: Object.fromEntries(checks.map((x) => [x.check_id, x.answer as Answer])),
            sources: Object.fromEntries(checks.filter((x) => x.source_url).map((x) => [x.check_id, x.source_url])),
            outcome: { status: r.status, code: r.code, decidingCheckId: r.deciding_check, sendToScholar: false, useConditions: [], rewardRulings: [] } },
        ).changes;
      }
    }
    const open = open_;
    const questions = (await db.prepare(`${OPEN_QUESTIONS} AND (q.asset_id = ? OR q.ruling_id = ?) ORDER BY q.created_at`)
      .bind(r.asset_id, r.id).all<Record<string, any>>()).results;
    // The wording the ruling was decided under; older rulings did not record it, so today's wording is shown for them.
    const deciding = r.deciding_question ? { question: r.deciding_question as string } : await db.prepare("SELECT question FROM catalog_checks WHERE id = ? AND version = ?")
      .bind(r.deciding_check, r.criteria_version).first<{ question: string }>();
    const networks = (await db.prepare("SELECT network, address FROM network_addresses WHERE ruling_id = ? ORDER BY network, address")
      .bind(r.id).all<Record<string, string>>()).results;
    const publicText = await db.prepare(`SELECT p.what, p.why, p.how, p.know, p.usage_line, rc.name AS company_name, rc.stock_ticker AS company_ticker, rc.exchange AS company_exchange
      FROM public_fields p LEFT JOIN ruling_company rc ON rc.ruling_id = p.ruling_id WHERE p.ruling_id = ?`).bind(r.id).first<Record<string, string | null>>();
    return c.html(<RulingPage r={r} checks={checks} changes={changes} previous={previous} previousPublished={basePublished} isOpen={open}
      questions={questions} decidingText={deciding?.question ?? null} publicText={publicText} networks={networks} published={await isPublic(db, r.id)}
      detailChanges={await detailHistory(db, r.asset_id)} />);
  });

  desk.get("/rulings/:id/card", async (c) => {
    const db = c.env.DB;
    const r = await load(db, c.req.param("id"));
    const pub = r && (await db.prepare("SELECT card_json FROM public_fields WHERE ruling_id = ?").bind(r.id).first<{ card_json: string }>());
    if (!r || !pub?.card_json) return c.notFound();
    return c.html(<CardPage r={r} card={JSON.parse(pub.card_json)} />);
  });

  const act = (fn: (db: D1Database, id: string, form: Record<string, string>, by: string) => Promise<void>, back = "/desk/queue") => async (c: any) => {
    const form = (await c.req.parseBody()) as Record<string, string>;
    try {
      await fn(c.env.DB, c.req.param("id"), form, c.get("scholar"));
    } catch (e) {
      if (e instanceof Refused) return c.text((e as Error).message, 422);
      throw e;
    }
    const to = typeof form.back === "string" && /^\/desk\/[\w\-\/]*(#[\w-]+)?$/.test(form.back) ? form.back : back;
    return c.redirect(to, 303);
  };
  desk.post("/rulings/:id/approve", act((db, id, _f, by) => approve(db, id, by)));
  desk.post("/rulings/:id/return", act((db, id, f) => returnWithNote(db, id, f.note ?? "")));
  desk.post("/rulings/:id/withdraw", act((db, id, f) => withdraw(db, id, f.note ?? "")));
  desk.post("/rulings/:id/reopen", act((db, id, f) => reopen(db, id, f.note ?? "", f.action === "withdraw")));

  desk.post("/requests/token", act(async (db, _id, f) => {
    const name = f.name?.trim(), ticker = f.ticker?.trim().toUpperCase();
    if (!name || !ticker) throw new Refused("Give the token's name and ticker");
    const note = f.note?.trim();
    await db.prepare("INSERT INTO requests (id, type, text, at) VALUES (?, 'scholar-token', ?, ?)")
      .bind(crypto.randomUUID(), `${name} (${ticker})${note ? `: ${note}` : ""}`, new Date().toISOString()).run();
  }));

  // Takes back a token request the AI Analyst has not yet acted on. Kept as done, with the reason, for the record.
  desk.post("/requests/:id/withdraw", act(async (db, id) => {
    const r = await db.prepare("UPDATE requests SET status = 'done', result = 'Withdrawn by the Scholar' WHERE id = ? AND type = 'scholar-token' AND status = 'open'")
      .bind(id).run();
    if (!r.meta.changes) throw new Refused("This request has already been handled or withdrawn");
  }));

  // Corrects a token's name, ticker, CoinGecko id or CoinMarketCap id, with a note; returns to the ruling page.
  desk.post("/assets/:id/details", async (c) => {
    const f = await c.req.parseBody() as Record<string, string>;
    try {
      await correctDetails(c.env.DB, c.req.param("id"), { name: f.name, ticker: f.ticker, coingeckoId: f.coingeckoId, cmcId: f.cmcId, note: f.note }, c.get("scholar"));
    } catch (e) {
      if (e instanceof Refused) return c.text(e.message, 422);
      throw e;
    }
    const back = /^[\w-]+$/.test(f.rulingId ?? "") ? `/desk/rulings/${f.rulingId}#details` : `/desk/tokens/${c.req.param("id")}#details`;
    return c.redirect(back, 303);
  });

  desk.post("/waves", act(async (db, _id, f) => {
    const size = Number(f.size);
    if (!Number.isInteger(size) || size < 1 || size > 5000) throw new Refused("Choose a size between 1 and 5000");
    try { await freezeWave(db, size); } catch (e) { throw new Refused((e as Error).message); }
  }));

  desk.get("/questions", async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT q.id, q.asset_id, a.name AS asset_name, q.question, q.context, q.options_json AS options, q.answer, q.answered_at, q.applied
       FROM questions q LEFT JOIN assets a ON a.id = q.asset_id WHERE q.answer IS NOT NULL AND q.question NOT LIKE 'Returned by the Checker%' ORDER BY q.created_at`,
    ).all<Record<string, any>>();
    const open = (await c.env.DB.prepare(`${OPEN_QUESTIONS} ORDER BY q.created_at`).all<Record<string, any>>()).results;
    return c.html(<QuestionsPage open={open} answered={results} />);
  });

  // Choosing a finished answer publishes its ruling at once, with the text shown beside it.
  desk.post("/questions/:id/choose", act(async (db, id, f, by) => {
    const n = Number(f.option);
    if (!/^\d$/.test(f.option ?? "") || !Number.isInteger(n)) throw new Refused("Choose one of the answers shown");
    await chooseAnswer(db, id, n, by);
  }, "/desk/questions"));

  desk.post("/questions/:id/answer", act(async (db, id, f) => {
    if (!f.answer?.trim()) throw new Refused("An answer is required");
    const at = new Date().toISOString();
    // A token is asked about once: an older open question on the same token is closed with the same answer.
    await db.batch([
      db.prepare(`UPDATE questions SET answer = ?1, answered_at = ?2, applied = 1 WHERE answer IS NULL AND id != ?3
        AND asset_id = (SELECT asset_id FROM questions WHERE id = ?3 AND answer IS NULL)`).bind(f.answer.trim(), at, id),
      db.prepare("UPDATE questions SET answer = ?, answered_at = ? WHERE id = ? AND answer IS NULL").bind(f.answer.trim(), at, id),
    ]);
  }, "/desk/questions"));

  desk.get("/rules", async (c) => {
    const { results } = await c.env.DB.prepare("SELECT * FROM rule_proposals ORDER BY decision IS NOT NULL, id").all();
    return c.html(<RulesPage rows={results} />);
  });

  desk.post("/rules/:id/decide", act(async (db, id, f) => {
    if (f.decision !== "approved" && f.decision !== "rejected") throw new Refused("Choose Approve or Reject");
    await db.prepare("UPDATE rule_proposals SET decision = ?, note = ? WHERE id = ? AND decision IS NULL")
      .bind(f.decision, f.note?.trim() || null, id).run();
  }, "/desk/rules"));

  // Data check: what the daily look over every published ruling found, and the spot-check list. Changes no ruling.
  desk.get("/quality", async (c) => c.html(<QualityPage v={await qualityView(c.env.DB)} />));
  desk.post("/quality/run", async (c) => {
    await runQuality(c.env.DB);
    return c.redirect("/desk/quality", 303);
  });
  desk.post("/quality/decide", act((db, _id, f, by) => decideQuality(db, f, by), "/desk/quality"));

  // Every token once, with its result and stage. It replaced the Approved tab, whose address still works.
  desk.get("/library", (c) => c.redirect("/desk/tokens"));
  desk.get("/tokens", async (c) => c.html(<TokensPage rows={await tokenList(c.env.DB)} />));

  desk.get("/tokens/:id", async (c) => {
    const db = c.env.DB, id = c.req.param("id");
    const t = (await tokenList(db, id))[0];
    if (!t) return c.notFound();
    const a = (await db.prepare("SELECT name, ticker, coingecko_id, cmc_id FROM assets WHERE id = ?").bind(id).first<Record<string, any>>())!;
    const text = t.rulingId ? await db.prepare("SELECT what, why, how, know, usage_line FROM public_fields WHERE ruling_id = ?").bind(t.rulingId).first<Record<string, any>>() : null;
    const networks = t.rulingId ? (await db.prepare("SELECT network, address FROM network_addresses WHERE ruling_id = ? ORDER BY network, address").bind(t.rulingId).all<Record<string, any>>()).results : [];
    const copies = (await db.prepare(`SELECT c.name, c.ticker, k.chain_ids, (SELECT d.decision FROM copy_decisions d WHERE d.check_id = k.id) AS decision
      FROM copies c JOIN copy_checks k ON k.copy_id = c.id WHERE c.original_asset_id = ? AND NOT EXISTS (SELECT 1 FROM copy_checks n WHERE n.copy_id = c.id AND n.rowid > k.rowid) ORDER BY c.name`).bind(id).all<Record<string, any>>()).results;
    return c.html(<TokenPage t={t} a={a} story={await tokenStory(db, id)} text={text} networks={networks} copies={copies} />);
  });

  // The engine's own state, and everything to manage.
  desk.get("/system", async (c) => {
    const db = c.env.DB;
    const asked = (await db.prepare("SELECT id, text, at FROM requests WHERE type = 'scholar-token' AND status = 'open' ORDER BY at").all<Record<string, any>>()).results;
    const rules = (await db.prepare("SELECT COUNT(*) AS n FROM rule_proposals WHERE decision IS NULL").first<{ n: number }>())!.n;
    return c.html(<SystemPage h={asShown(await latestHealth(db))} progress={await waveProgress(db)} fastLane={(await fastLane(db, 50)).length} asked={asked} rules={rules}
      alertTest={c.req.query("alert") ? { kind: c.req.query("alert")!, why: c.req.query("why") ?? "" } : null} />);
  });

  // Every network name the AI Analyst has given, with the swap chain it maps to (token identity, PR 1).
  desk.get("/networks", async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT network, COUNT(*) AS entries, COUNT(DISTINCT asset_id) AS tokens FROM network_addresses
       GROUP BY network ORDER BY entries DESC, network`,
    ).all<{ network: string; entries: number; tokens: number }>();
    return c.html(<NetworksPage rows={results.map((r) => ({ ...r, chainId: chainIdFor(r.network) }))} />);
  });

  // Copies (token identity, PR 2): whether each bridged or wrapped copy counts as its original asset.
  desk.get("/copies", async (c) => c.html(<CopiesPage waiting={await waitingChecks(c.env.DB)} decided={await decidedChecks(c.env.DB)} links={await pendingLinks(c.env.DB)} />));

  desk.post("/wrap-links/:id/decide", act(async (db, id, f, by) => {
    if (f.decision !== "confirmed" && f.decision !== "rejected") throw new Refused("Choose Confirm or Reject");
    await decideLink(db, id, f.decision, { note: f.note, by });
  }, "/desk/copies"));

  desk.post("/copies/approve-suggested", async (c) => {
    await approveSuggested(c.env.DB, c.get("scholar"));
    return c.redirect("/desk/copies", 303);
  });

  desk.post("/copies/:id/decide", act(async (db, id, f, by) => {
    const decision = f.decision as Decision;
    if (!["inherits", "own_ruling", "returned"].includes(decision)) throw new Refused("Choose one of the three buttons");
    await decideCopy(db, id, decision, { note: f.note, ownAssetId: f.ownAssetId, by });
  }, "/desk/copies"));

  const clients = async (db: D1Database) =>
    (await db.prepare(
      `SELECT c.id, c.name, c.preliminary, c.created_at, c.revoked_at, c.last_used_at,
         COALESCE((SELECT u.requests FROM api_usage u WHERE u.client_id = c.id AND u.day = date('now')), 0) AS requests_today
       FROM api_clients c ORDER BY c.created_at`,
    ).all()).results;

  desk.get("/rulebook", async (c) => {
    let catalog;
    try { catalog = await loadCatalog(c.env.DB); } catch { catalog = { version: "1.0", sections: {} }; }
    return c.html(<RulebookPage catalog={catalog} />);
  });

  desk.get("/report", async (c) => c.json(await weeklyReport(c.env.DB, c.req.query("days"))));

  desk.get("/keys", async (c) => c.html(<KeysPage clients={await clients(c.env.DB)} />));

  desk.post("/keys", async (c) => {
    const f = (await c.req.parseBody()) as Record<string, string>;
    const name = f.name?.trim();
    if (!name) return c.text("A client name is required", 422);
    const key = newKey();
    await c.env.DB.prepare("INSERT INTO api_clients (id, name, key_hash, preliminary, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), name, await hashKey(key), f.preliminary ? 1 : 0, new Date().toISOString()).run();
    c.header("Cache-Control", "no-store");
    return c.html(<KeysPage clients={await clients(c.env.DB)} newKey={key} name={name} />);
  });

  desk.post("/keys/:id/revoke", async (c) => {
    await c.env.DB.prepare("UPDATE api_clients SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(new Date().toISOString(), c.req.param("id")).run();
    return c.redirect("/desk/keys", 303);
  });

  return desk;
}
