import type { PublicCard } from "../public/build";
import type { Change } from "../review/compare";
import type { WaveProgress } from "../waves";
import type { Health } from "../health";
import type { Catalog } from "../catalog/load";
import { CODE_BY_ID, CODES, outcomeStatus, SECTIONS, STANDING } from "../rulebook";
import { Layout, Section, Status } from "./layout";
import { NAJM_STAR } from "./brand";
import { ANALYST_SCHEDULE_TEXT, dubaiTime, nextAnalystRun } from "../schedule";
import { chainIdFor, SWAP_CHAINS } from "../chains";
import { suggestion, type CheckFacts } from "../copies";
import { CHECKS, type QualityView, type TokenRef } from "../quality";
import { DETAIL_FIELDS } from "../details";
import type { FinishedAnswer } from "../review/answers";
import type { Stage, StoryLine, TokenRow } from "../tokens";
import { Address, AnySource, CheckYourself, type Place, RichText, type Rule, RuleBox, safeUrl, SourceLink } from "./explain";

type Row = Record<string, any>;

const optionsOf = (json: string | null): string[] => {
  try { return json ? (JSON.parse(json) as string[]) : []; } catch { return []; }
};

/** What a draft is compared with: the token's published ruling, or the old system's status when nothing is published yet. */
const baseStatus = (r: Row): string | null => r.pub_status ?? r.old_status ?? null;

/** "Same as before" or "Changed: Halal → Haram". A change to a published ruling says so, because approving it changes what clients see. */
export const Comparison = ({ r }: { r: Row }) => {
  const base = baseStatus(r);
  return !base ? <span class="muted">New: no earlier status</span>
    : base === r.status ? <span class="same">✓ Same as before</span>
    : <span class="changed">{r.pub_status ? "Changes the published ruling" : "Changed"}: {base} → {r.status}</span>;
};

/** The Checker's verdict on a waiting draft. */
export const CheckTag = ({ r }: { r: Row }) =>
  r.check_verdict === "passed" ? <span class="tag-ok" title={r.check_summary}>✓ Checked</span>
    : r.check_verdict ? <span class="flag" title={r.check_summary}>The Checker found a problem</span>
    : <span class="muted">Not checked yet</span>;

const CheckDetails = ({ r }: { r: Row }) => {
  let problems: { where: string; problem: string; sourceUrl?: string }[] = [];
  try { problems = JSON.parse(r.check_problems ?? "[]"); } catch { /* shown without the list */ }
  return (
    <>
      <p><CheckTag r={r} />{r.check_at && <span class="muted"> {dubaiTime(r.check_at)}</span>}</p>
      {r.check_summary && <p><RichText text={r.check_summary} /></p>}
      {problems.length > 0 && <ul>{problems.map((p) => <li><b>{p.where}:</b> <RichText text={p.problem} /> <SourceLink url={p.sourceUrl} /></li>)}</ul>}
    </>
  );
};

/** Published facts this draft would change: easy to miss when the result stays the same, so they are shown first. */
const ChangedFacts = ({ r }: { r: Row }) => r.changed_facts?.length ? (
  <div class="note changed-facts">
    <p><b>This draft changes facts that clients already have:</b></p>
    <ul>{(r.changed_facts as string[]).map((f) => <li>{f}</li>)}</ul>
  </div>
) : null;

interface QuestionBackground { about?: string; facts?: { text: string; source?: string }[]; notFound?: string[]; rule?: Rule; places?: Place[] }
/** A question's background as data, or null for older plain text. */
const backgroundOf = (context: string | null): QuestionBackground | null => {
  if (!context?.trim().startsWith("{")) return null;
  try { const s = JSON.parse(context) as QuestionBackground; return s?.about ? s : null; } catch { return null; }
};

/** A question's background: structured (what it is, facts found, not found) or older plain text kept line by line. */
const QuestionContext = ({ context }: { context: string | null }) => {
  if (!context) return null;
  const s = backgroundOf(context);
  if (!s) return <div class="ctx">{context.split(/\n+/).filter((l) => l.trim()).map((l) => <p><RichText text={l} /></p>)}</div>;
  return (
    <div class="ctx">
      {(s.facts ?? []).length > 0 && (
        <>
          <p class="lbl">Facts found</p>
          <ul>{(s.facts ?? []).map((f) => <li><RichText text={f.text} /> <SourceLink url={f.source} /></li>)}</ul>
        </>
      )}
      {(s.notFound ?? []).length > 0 && (
        <>
          <p class="lbl">Not found</p>
          <ul>{(s.notFound ?? []).map((n) => <li><RichText text={n} /></li>)}</ul>
        </>
      )}
    </div>
  );
};

/** A question whose finished answers the Checker has not tested yet: not for the Scholar so far. */
const withChecker = (q: Row) => !!q.finished && !q.own_verdict;

/** The finished answers side by side: each with its result and the exact text users would read. One press publishes it. */
const FinishedAnswers = ({ q, back }: { q: Row; back?: string }) => {
  const answers = parsed<FinishedAnswer[]>(q.finished, []);
  return (
    <>
      <p class="lbl">Your answer</p>
      <p class="muted" style="margin:0 0 10px">Each card shows what users will read. Choosing one publishes it exactly as shown.</p>
      <div class="answers">
        {answers.map((a, i) => (
          <form method="post" action={`/desk/questions/${q.id}/choose`} class={`answer an-${a.status.split(" ")[0]}`}>
            {back && <input type="hidden" name="back" value={back} />}
            <input type="hidden" name="option" value={String(i)} />
            <p class="an-label">{a.label}</p>
            <p><Status status={a.status} code={a.code} big /></p>
            <p><b>{a.usageLine}</b></p>
            <p>{a.why}</p>
            <p>{a.how}</p>
            {a.know && <p>{a.know}</p>}
            <p class="muted">What it is: {a.what}</p>
            <button class="approve">✓ Publish as {a.status}</button>
          </form>
        ))}
      </div>
      <details class="none-fits">
        <summary>None of these fits</summary>
        <form method="post" action={`/desk/questions/${q.id}/answer`} style="margin-top:8px">
          {back && <input type="hidden" name="back" value={back} />}
          <textarea name="answer" rows={3} required placeholder="Your decision, or what should be checked, in your own words"></textarea>
          <p style="margin:10px 0 0"><button class="ghost">Send to the AI Analyst</button> <span class="muted">It comes back to you prepared and checked again.</span></p>
        </form>
      </details>
    </>
  );
};

/** One open question, in the order he needs it: the token, the question, the facts, the rule, the pages to check, then the answer. */
export const QuestionBox = ({ q, back }: { q: Row; back?: string }) => {
  const options = optionsOf(q.options);
  const b = backgroundOf(q.context);
  // Older questions name no pages to check: their facts' own sources are listed, each with what it showed.
  const places: Place[] = b?.places?.length ? b.places : (b?.facts ?? []).filter((f) => f.source).map((f) => ({ url: f.source!, lookFor: f.text }));
  return (
    <div class="card qcard">
      <p class="who">{q.asset_name ? `${q.asset_name} (${q.asset_id})` : q.asset_id ?? "General question"}</p>
      {q.finished && <CheckDetails r={{ check_verdict: q.own_verdict, check_summary: q.own_summary, check_problems: q.own_problems }} />}
      {!q.finished && q.check_summary && <p><span class="flag">The Checker found a problem with this token's draft</span> {q.check_summary}</p>}
      {b?.about && <div class="ctx"><p class="lbl">What this token is</p><p><RichText text={b.about} /></p></div>}
      <p class="ask">{q.question}</p>
      <QuestionContext context={q.context} />
      <RuleBox rule={b?.rule} mentions={[q.question, ...options]} />
      <CheckYourself places={places} coingeckoId={q.coingecko_id} />
      {q.finished ? <FinishedAnswers q={q} back={back} /> : <form method="post" action={`/desk/questions/${q.id}/answer`}>
        {back && <input type="hidden" name="back" value={back} />}
        {options.length > 0 && (
          <>
            <p class="muted" style="margin:0">Choose an option, or Other to write your own:</p>
            <div class="chips">
              {options.map((o) => <button type="button" class="chip" data-fill={o}>{o}</button>)}
              <button type="button" class="chip other" data-other>Other…</button>
            </div>
          </>
        )}
        <textarea name="answer" rows={3} required placeholder="Your answer (you can add reasons or conditions)"></textarea>
        <p style="margin:10px 0 0"><button>Save answer</button></p>
      </form>}
    </div>
  );
};

/** Sort keys for the desk tables: results by status then code, confidence from High to Low. */
const STATUS_RANK: Record<string, number> = { Halal: 1, Doubtful: 2, Haram: 3, "Haram: not an asset": 3, "Check the company": 4 };
const resultKey = (status?: string | null, code?: string | null) => (status ? `${STATUS_RANK[status] ?? 8}-${code ?? ""}` : "9-");
const CONFIDENCE_RANK: Record<string, string> = { High: "1", Medium: "2", Low: "3" };

/** In the one-click "Approve these" set: same status as the old system (the table's rows), High confidence, no open question. */
/** Must agree with MATCHING in routes/desk.tsx: what the green button approves. */
const oneClick = (r: Row) => r.confidence === "High" && !(r.open_questions > 0) && !r.send_to_scholar && !r.changed_facts?.length
  && r.check_verdict === "passed" && r.old_status === r.status && r.old_code === r.code && (!r.pub_status || (r.pub_status === r.status && r.pub_code === r.code));

const DraftTable = ({ rows, approve = false, back = "/desk/queue" }: { rows: Row[]; approve?: boolean; back?: string }) => (
  <table class="sortable">
    <thead><tr><th data-sortable>Token</th><th data-sortable>Old system</th><th data-sortable>New result</th><th data-sortable>Compared</th><th data-sortable>Confidence</th><th></th></tr></thead>
    <tbody>
      {rows.map((r) => (
        <tr {...(approve && oneClick(r) ? { "data-eligible": "1", class: "elig" } : {})}>
          <td class="token" data-sort={String(r.name ?? "").toLowerCase()}><a href={`/desk/rulings/${r.id}`}>{r.name} ({r.ticker})</a><br /><span class="muted">{r.review_type === "Re-review" ? "Re-review" : "First review"}</span></td>
          <td data-sort={resultKey(r.old_status, r.old_code)}><Status status={r.old_status} code={r.old_code} /></td>
          <td data-sort={resultKey(r.status, r.code)}><Status status={r.status} code={r.code} /></td>
          <td><Comparison r={r} />{r.open_questions > 0 && <><br /><span class="flag">Question waiting</span></>}
            <br /><CheckTag r={r} />
            {approve && oneClick(r) && <><br /><span class="tag-ok" title="Approved when you press the green button above">✓ In one-click approval</span></>}</td>
          <td data-sort={CONFIDENCE_RANK[r.confidence] ?? "9"}>{r.confidence}</td>
          <td class="acts">
            <a class="btn" href={`/desk/rulings/${r.id}`}>Open</a>
            {approve && (
              <form method="post" action={`/desk/rulings/${r.id}/approve`} class="inline">
                <input type="hidden" name="back" value={back} />
                <button class="approve" disabled={r.open_questions > 0} title={r.open_questions > 0 ? "Answer the waiting question first" : "Approve this draft"}>Approve</button>
              </form>
            )}
          </td>
        </tr>
      ))}
    </tbody>
  </table>
);

const pct = (n: number, total: number) => (total ? Math.round((n / total) * 1000) / 10 : 0);

/** The newest wave's progress bar, the fast lane, the Scholar's token requests and the two forms. */
const WavePanel = ({ progress, fastLane, asked, back = "/desk/queue" }: { progress: WaveProgress | null; fastLane: number; asked: Row[]; back?: string }) => (
  <Section cls="s-main" title={progress ? `Top ${progress.size} list` : "Top tokens list"}>
    {progress ? (
      <>
        <p class="muted" style="margin:0 0 8px">Fixed from the ranking of {progress.snapshotAt.slice(0, 10)}. The AI Analyst works through it from the top.</p>
        <div class="pbar" title={`${progress.approved} approved, ${progress.drafted} drafted, ${progress.toGo} to go`}>
          <span class="b-ok" style={`width:${pct(progress.approved, progress.size)}%`}></span>
          <span class="b-dr" style={`width:${pct(progress.drafted, progress.size)}%`}></span>
        </div>
        <div class="legend">
          <span data-approved={String(progress.approved)}><i class="dot b-ok"></i><b>{progress.approved}</b> approved</span>
          <span data-drafted={String(progress.drafted)}><i class="dot b-dr"></i><b>{progress.drafted}</b> drafted, not published yet</span>
          <span data-togo={String(progress.toGo)}><i class="dot b-to"></i><b>{progress.toGo}</b> to go</span>
          <span><b>{fastLane}</b> on the fast track (7 nights in the top 100)</span>
        </div>
      </>
    ) : <p class="empty">No list has been fixed yet.</p>}
    <div class="forms">
      <form method="post" action="/desk/requests/token" class="card">
        <input type="hidden" name="back" value={back} />
        <h3 style="margin-top:0">Ask for a token</h3>
        <p class="muted" style="margin:0 0 8px">It goes to the front of the AI Analyst's next run.</p>
        <div class="row2"><input name="name" placeholder="Name, e.g. World Liberty USD" required /><input name="ticker" placeholder="Ticker" required /></div>
        <input name="note" placeholder="Note (optional)" style="margin-top:8px" />
        <p style="margin:10px 0 0"><button>Add to the queue</button></p>
        {asked.length > 0 && (
          <div class="muted" style="margin:10px 0 0">
            Waiting:
            {asked.map((a) => (
              <div class="asked" style="margin-top:4px">
                {a.text}{" "}
                <button class="ghost" type="submit" formaction={`/desk/requests/${a.id}/withdraw`} formnovalidate>Withdraw</button>
              </div>
            ))}
          </div>
        )}
      </form>
      <form method="post" action="/desk/waves" class="card">
        <input type="hidden" name="back" value={back} />
        <h3 style="margin-top:0">Fix the next list</h3>
        <p class="muted" style="margin:0 0 8px">When this list is done, fix a new one from the latest ranking. Tokens already reviewed are skipped.</p>
        <div class="row2"><input name="size" type="number" min="1" max="5000" value="500" required /><button class="ghost">Fix list</button></div>
      </form>
    </div>
  </Section>
);

const LEVEL_TEXT = { green: "All is well", amber: "Needs a look", red: "Something is wrong" } as const;

/** The engine's own daily self-check, at the top of the To do tab: one line when green, one line per amber or red check otherwise. */
export const HealthBox = ({ h, alertTest = null }: { h: Health; alertTest?: { kind: string; why: string } | null }) => {
  const issues = h.checks.filter((c) => c.level !== "green");
  return (
    <div class={`health h-${h.level}`} id="health">
      <div class="health-head">
        <span class="dot" aria-hidden="true"></span>
        <b>Engine status: {LEVEL_TEXT[h.level]}</b>
        <span class="muted">Checked {dubaiTime(h.checkedAt)} (Dubai)</span>
        <form method="post" action="/desk/health/check"><button class="ghost">Check now</button></form>
        <form method="post" action="/desk/alert/test"><button class="ghost" title="Sends one email through Brevo to confirm red alerts will reach you">Send a test email</button></form>
      </div>
      {alertTest && (alertTest.kind === "sent"
        ? <p class="health-line">Test email sent. Check your inbox (and spam folder).</p>
        : <p class="health-line flag">Test email not sent: {alertTest.kind === "skipped" ? "the Brevo key or sender address is not set in Cloudflare yet." : `Brevo refused it (${alertTest.why}).`}</p>)}
      {issues.length === 0
        ? <p class="health-line">The AI Analyst, nightly job, backup, market ranking and returned tokens are on time, and database usage is well within the free plan.</p>
        : <ul class="health-lines">{issues.map((c) => <li class={`h-${c.level}`}><span class="dot" aria-hidden="true"></span><b>{c.label}:</b> {c.reason}</li>)}</ul>}
      <details><summary>All checks</summary>
        <ul class="health-lines">{h.checks.map((c) => <li class={`h-${c.level}`}><span class="dot" aria-hidden="true"></span><b>{c.label}:</b> {c.reason}</li>)}</ul>
      </details>
    </div>
  );
};

export const QueuePage = ({ drafts, returned, questions, approved, eligible: _eligible, progress = null, fastLane = 0, asked = [], analystSeen = null, health = null, alertTest = null }: {
  drafts: Row[]; returned: Row[]; questions: Row[]; approved: number; eligible: number;
  progress?: WaveProgress | null; fastLane?: number; asked?: Row[]; analystSeen?: string | null; health?: Health | null; alertTest?: { kind: string; why: string } | null;
}) => {
  const waiting = drafts.filter((r) => r.pending_at);
  // The Checker comes first: what it has not tested yet is listed apart and asks nothing of him.
  const testing = drafts.filter((r) => !r.pending_at && !r.check_verdict);
  const ready = drafts.filter((r) => !r.pending_at && r.check_verdict);
  const asked_ = questions.filter((q) => !withChecker(q)), asking = questions.filter(withChecker);
  const changed = ready.filter((r) => baseStatus(r) !== r.status);
  // The one-click set first, so what the green button approves sits together at the top.
  const same = ready.filter((r) => baseStatus(r) === r.status).sort((a, b) => Number(oneClick(b)) - Number(oneClick(a)));
  const marked = same.filter(oneClick);
  return (
    <Layout title="To do" active="/desk/queue">
      {health && <HealthBox h={health} alertTest={alertTest} />}
      <div class="tiles">
        <a class="tile" href="#questions" style="--c:var(--q)"><b>{asked_.length}</b><span>Questions waiting</span></a>
        <a class="tile" href="#changed" style="--c:var(--chg)"><b>{changed.length}</b><span>Drafts changed or new</span></a>
        <a class="tile" href="#matching" style="--c:var(--ok)"><b>{same.length}</b><span>Drafts that match</span></a>
        <a class="tile" href="/desk/tokens" style="--c:var(--lib)"><b>{approved}</b><span>Approved tokens</span></a>
      </div>

      <WavePanel progress={progress} fastLane={fastLane} asked={asked} />

      <Section id="questions" cls="s-q" num="1" title="Questions waiting for your answer" count={asked_.length}
        hint="Answer these first: a draft with an open question cannot be settled until you do.">
        {asked_.length === 0 ? <p class="empty">Nothing here.</p> : asked_.map((q) => <QuestionBox q={q} back="/desk/queue" />)}
      </Section>

      <Section id="changed" cls="s-chg" num="2" title="Drafts that changed, or are new" count={changed.length}
        hint="Open each one, then approve it or return it with a note.">
        {changed.length === 0 ? <p class="empty">Nothing here.</p> : <DraftTable rows={changed} back="/desk/queue#changed" />}
      </Section>

      <Section id="matching" cls="s-ok" num="3" title="Drafts that match the earlier ruling" count={same.length}>
        {same.length === 0 ? <p class="empty">Nothing here.</p> : (
          <>
            <form method="post" action="/desk/approve-matching" class="card oneclick">
              <div>
                <b>{marked.length}</b> of these are marked <span class="tag-ok">✓ In one-click approval</span>: same status and code as the old system, High confidence, no open question, not marked by the engine for your own look, and passed by the Checker.
                {marked.length > 0 && <p class="muted" style="margin:6px 0 0">The button approves: {marked.map((r) => r.ticker).join(", ")}.</p>}
              </div>
              <button class="approve" disabled={marked.length === 0}>Approve the {marked.length} marked {marked.length === 1 ? "draft" : "drafts"}</button>
            </form>
            <DraftTable rows={same} approve back="/desk/queue#matching" />
          </>
        )}
      </Section>

      {testing.length + asking.length > 0 && (
        <Section id="testing" cls="s-wait" title="With the Checker" count={testing.length + asking.length}
          hint="Being tested before they reach you. No action needed: each moves up, or goes back to the AI Analyst, after the Checker's next night.">
          <table>
            <thead><tr><th>Token</th><th>What</th><th>Result</th><th>Since</th></tr></thead>
            <tbody>
              {asking.map((q) => <tr><td class="token">{q.asset_name}</td><td>Question</td><td class="muted">Depends on your answer</td><td>{String(q.created_at).slice(0, 10)}</td></tr>)}
              {testing.map((r) => <tr><td class="token"><a href={`/desk/rulings/${r.id}`}>{r.name} ({r.ticker})</a></td><td>Draft{r.open_questions > 0 ? ", with a question above" : ""}</td><td><Status status={r.status} code={r.code} /></td><td>{String(r.created_at).slice(0, 10)}</td></tr>)}
            </tbody>
          </table>
        </Section>
      )}

      {waiting.length > 0 && (
        <Section id="waiting" cls="s-wait" title="Waiting for the AI Analyst" count={waiting.length}
          hint="You answered a question on these tokens after their drafts were written. The AI Analyst redrafts them on its next run; the new drafts come back above. No action needed.">
          <table>
            <thead><tr><th>Token</th><th>Current draft</th><th>Your answer</th><th>Answered</th></tr></thead>
            <tbody>{waiting.map((r) => (
              <tr>
                <td class="token"><a href={`/desk/rulings/${r.id}`}>{r.name} ({r.ticker})</a></td>
                <td><Status status={r.status} code={r.code} /></td>
                <td>{r.pending_answer}</td>
                <td>{String(r.pending_at).slice(0, 10)}</td>
              </tr>
            ))}</tbody>
          </table>
        </Section>
      )}

      <Section id="returned" cls="s-ret" title="Returned or reopened, waiting for a new draft" count={returned.length}>
        <p class="hint">
          The AI Analyst runs {ANALYST_SCHEDULE_TEXT} and redrafts these first. Next run: <b>{dubaiTime(nextAnalystRun())}</b> (Dubai time).
          {" "}AI Analyst last checked in: <b>{analystSeen ? dubaiTime(analystSeen) : "not yet recorded"}</b>.
        </p>
        {returned.length === 0 ? <p class="empty">Nothing here.</p> : (
          <table>
            <thead><tr><th>Token</th><th>Note</th><th>Returned</th></tr></thead>
            <tbody>{returned.map((r) => {
              const missed = analystSeen && r.returned_at && analystSeen > r.returned_at;
              return (
                <tr>
                  <td class="token"><a href={`/desk/rulings/${r.id}`}>{r.name} ({r.ticker})</a></td>
                  <td>{r.detail}</td>
                  <td>{r.returned_at ? dubaiTime(r.returned_at) : ""}
                    {missed && <><br /><span class="flag" title="The AI Analyst has checked in since you returned it, but no new draft has arrived yet">Not redrafted on the last run</span></>}</td>
                </tr>
              );
            })}</tbody>
          </table>
        )}
      </Section>
    </Layout>
  );
};

const CONFIDENCE_WHY: Record<string, string> = {
  High: "every deciding fact comes from a primary source it read",
  Medium: "at least one deciding fact rests on a secondary source",
  Low: "a deciding fact could not be found, or the sources disagree",
};
const resultPhrase = (status?: string | null, code?: string | null) =>
  status ? `${status}${code ? ` (${code}${CODE_BY_ID[code] ? `: ${CODE_BY_ID[code].name.toLowerCase()}` : ""})` : ""}` : "no status";

/** One plain paragraph saying how the result was reached, built from the draft's own data. */
const InShort = ({ r, checks, decidingText }: { r: Row; checks: Row[]; decidingText: string | null }) => {
  const deciding = checks.find((c) => c.check_id === r.deciding_check);
  const answer = String(deciding?.answer ?? "yes");
  const q = decidingText ? ` ("${decidingText}")` : "";
  const how = decidingText?.startsWith("Otherwise")
    ? `because no earlier question in the ${r.class ?? ""} table applied, so its last line, ${r.deciding_check}, gives this result`
    : answer === "not_found"
      ? `because the AI Analyst could not find the facts for ${r.deciding_check}${q}`
      : `because the AI Analyst answered ${answer === "no" ? "No" : "Yes"} to ${r.deciding_check}${q}`;
  const old = r.pub_status
    ? `The published ruling is ${resultPhrase(r.pub_status, r.pub_code)}, so the result ${r.pub_status === r.status ? "is the same" : "has changed"}.`
    : r.old_status
    ? `The old system said ${resultPhrase(r.old_status, r.old_code)}, so the result ${r.old_status === r.status ? "is the same" : "has changed"}.`
    : "The old system had no status for this token.";
  return (
    <p class="inshort">
      <b>In short:</b> the engine reached <b>{resultPhrase(r.status, r.code)}</b> {how}. {old}{" "}
      This is a {r.review_type === "Re-review" ? "re-review" : "first review"}. The AI Analyst's confidence is {String(r.confidence ?? "").toLowerCase()}
      {CONFIDENCE_WHY[r.confidence] ? `: ${CONFIDENCE_WHY[r.confidence]}` : ""}.
    </p>
  );
};

/** The AI Analyst's plain-language report for the Scholar. */
const Briefing = ({ json, status }: { json: string | null; status?: string | null }) => {
  let b: { project?: string; token?: string; findings?: string[]; uncertain?: string[]; reasoning?: string; otherSide?: { point?: string; serious?: boolean } } | null = null;
  try { b = json ? JSON.parse(json) : null; } catch { b = null; }
  if (!b) return <p class="empty">This draft was written before briefings were required. Read the answers below, or return it with a note to get a briefing.</p>;
  return (
    <div class="briefing">
      <h3>What it is</h3><p><RichText text={b.project} /></p>
      <h3>What the token gives its holder</h3><p><RichText text={b.token} /></p>
      <h3>What matters for the ruling</h3><ul>{(b.findings ?? []).map((f) => <li><RichText text={f} /></li>)}</ul>
      {(b.uncertain ?? []).length > 0 && <><h3>What could not be confirmed</h3><ul class="unsure">{(b.uncertain ?? []).map((f) => <li><RichText text={f} /></li>)}</ul></>}
      <div class="why"><h3>{status ? `Why ${status}` : "Why this result"}</h3><p><RichText text={b.reasoning} /></p></div>
      {b.otherSide?.point && (
        <div class={`other${b.otherSide.serious ? " serious" : ""}`}>
          <h3>The strongest point the other way <span class="tag">{b.otherSide.serious ? "Needs your judgment" : "Clear case"}</span></h3>
          <p><RichText text={b.otherSide.point} /></p>
        </div>
      )}
    </div>
  );
};

/** The rule's exact wording and the engine's own account of the result: for reference, folded, never in the way of the decision. */
const HowReached = ({ r, checks, decidingText }: { r: Row; checks: Row[]; decidingText: string | null }) => (
  <details class="ib-more"><summary>The exact rule, and how the engine applied it</summary>
    <InShort r={r} checks={checks} decidingText={decidingText} />
    <RuleBox open rule={decidingText ? { checkId: r.deciding_check, wording: decidingText } : null} mentions={[r.code, r.pub_code]} />
  </details>
);

/** Said only when the facts are less than certain; a High confidence needs no words. */
const Certainty = ({ r }: { r: Row }) => r.confidence && r.confidence !== "High"
  ? <p class="flag certainty">{r.confidence === "Low" ? "The facts are weak" : "The facts are fairly certain"}: {CONFIDENCE_WHY[r.confidence]}.</p> : null;

const ANSWER_LABEL: Record<string, string> = { yes: "Yes", no: "No", not_found: "Not found" };

/** Corrects a token's name, ticker or ids at once, with a note. No review is redone. */
const DetailsForm = ({ r, back }: { r: Row; back?: string }) => (
        <form method="post" action={`/desk/assets/${r.asset_id}/details`} style="margin-top:8px">
          {back ? <input type="hidden" name="back" value={back} /> : <input type="hidden" name="rulingId" value={r.id} />}
          <p class="muted" style="margin:0 0 8px">Each box shows the current value. Change only what is wrong.</p>
          <div class="row2">
            <label class="field">Name<input name="name" value={r.name} required /></label>
            <label class="field">Ticker<input name="ticker" value={r.ticker} required /></label>
          </div>
          <div class="row2" style="margin-top:8px">
            <label class="field">CoinGecko id <span class="muted">(the "API id" on the token's CoinGecko page, e.g. telcoin-2; empty if none)</span><input name="coingeckoId" value={r.coingecko_id ?? ""} /></label>
            <label class="field">CoinMarketCap id <span class="muted">(a number; empty if none)</span><input name="cmcId" value={r.cmc_id ?? ""} /></label>
          </div>
          <label class="field" style="margin-top:8px">Note <span class="muted">(required: what was wrong, and where the right value comes from)</span><input name="note" required /></label>
          <p style="margin:8px 0 0"><button>Save the correction</button></p>
        </form>
);

export const RulingPage = ({ r, checks, changes, previous, previousPublished = false, isOpen, questions, decidingText, publicText = null, networks = [], published = false, detailChanges = [] }: {
  r: Row; checks: Row[]; changes: Change[] | null; previous: Row | null; previousPublished?: boolean; isOpen: boolean; questions: Row[]; decidingText: string | null;
  publicText?: Row | null; networks?: Row[]; published?: boolean; detailChanges?: Row[];
}) => (
  <Layout title={`${r.name} (${r.ticker})`} active="/desk/tokens">
    <a class="back" href={`/desk/tokens/${r.asset_id}`}>← {r.name}: the token's record</a>

    <Section cls="s-main" title="Result">
      <div class="hero">
        <div><span class="muted">{r.pub_status ? "Published now" : "Old system"}</span><br /><Status status={r.pub_status ?? r.old_status} code={r.pub_status ? r.pub_code : r.old_code} big /></div>
        <span class="arrow">→</span>
        <div><span class="muted">New draft</span><br /><Status status={r.status} code={r.code} big /></div>
        <div style="margin-left:auto"><Comparison r={r} /></div>
      </div>
      <ChangedFacts r={r} />
      <Certainty r={r} />
      <p class="meta">
        {r.earlier_status && <>Earlier published: {r.earlier_status} · </>}
        {previous && <>{previousPublished ? "Published ruling" : "Earlier ruling"}: <Status status={previous.status} code={previous.code} /> · </>}
        Table {r.class ?? ""}{r.asset_class && r.class && r.asset_class !== r.class && <> <span class="flag">not the token's registered class ({r.asset_class})</span></>} · criteria {r.criteria_version} · <a href={`/desk/rulings/${r.id}/card`}>See the card as users will</a>
        {safeUrl(r.card_url) && <> · <a href={safeUrl(r.card_url)!} target="_blank" rel="noopener noreferrer">Ruling report</a></>}
      </p>
    </Section>

    <Section cls="s-brief" title="AI Analyst's briefing" hint="A plain-language report from the AI Analyst, to help you decide. It is never shown to users.">
      <Briefing json={r.briefing ?? null} status={r.status} />
      <HowReached r={r} checks={checks} decidingText={decidingText} />
      <CheckYourself places={checks.map((c) => ({ url: c.source_url, lookFor: c.evidence ?? undefined }))} coingeckoId={r.coingecko_id} />
    </Section>

    {(isOpen || r.check_verdict) && (
      <Section cls="s-brief" title="The Checker" hint="A second AI opens the draft's sources and confirms that they support it. It never approves or changes a ruling.">
        <CheckDetails r={r} />
      </Section>
    )}

    {publicText && (
      <Section cls="s-main" title="What users will read" hint="This is exactly what every client receives. Approving the ruling approves this text.">
        <table class="kv">
          <tbody>
            <tr><td>Status</td><td><Status status={r.status} big /></td></tr>
            {publicText.usage_line && <tr><td>What to do</td><td><b>{publicText.usage_line}</b></td></tr>}
            <tr><td>What it is</td><td>{publicText.what ?? <span class="flag">Missing</span>}</td></tr>
            <tr><td>Why this ruling</td><td>{publicText.why ?? <span class="flag">Missing</span>}</td></tr>
            <tr><td>How to use it</td><td>{publicText.how ?? <span class="flag">Missing</span>}</td></tr>
            <tr><td>Things to know</td><td>{publicText.know ?? <span class="muted">None</span>}</td></tr>
            {(r.status === "Check the company" || publicText.company_name) && <tr><td>The company</td><td>{publicText.company_name
              ? <>{publicText.company_name} · {publicText.company_ticker} · {publicText.company_exchange}</>
              : <span class="flag">Missing</span>}</td></tr>}
            <tr id="networks"><td>Chains and addresses</td><td>{networks.length
              ? networks.map((n) => { const id = chainIdFor(n.network); return <div><b>{n.network}</b>{id !== null && <span class="muted"> (chainId {id})</span>} <Address network={n.network} address={n.address} /></div>; })
              : <span class="muted">None given with this draft</span>}
              <br /><span class="muted">Found in research; the protocol checks addresses on-chain.</span></td></tr>
          </tbody>
        </table>
      </Section>
    )}

    {questions.length > 0 && (
      <Section cls="s-q" title="Question waiting for your answer" count={questions.length}>
        {questions.map((q) => withChecker(q)
          ? <p>A question on this token is with the Checker. It reaches you once it has been tested; your answer will then decide the ruling.</p>
          : <QuestionBox q={q} back={`/desk/rulings/${r.id}`} />)}
      </Section>
    )}

    {isOpen && r.pending_at && (
      <div class="banner"><span>
        <b>Waiting for the AI Analyst.</b> You answered a question on this token on {String(r.pending_at).slice(0, 10)}, after this draft was written: "{r.pending_answer}". The AI Analyst will redraft it on its next run, following your answer. No action needed now; you decide on the new draft.
      </span></div>
    )}

    {isOpen && !r.pending_at && !questions.some((q) => q.finished) && (
      <Section cls="s-ok" title="Your decision">
        <div class="actions">
          <form class="inline" method="post" action={`/desk/rulings/${r.id}/approve`}><button class="approve">✓ Approve</button></form>
          <form method="post" action={`/desk/rulings/${r.id}/return`} style="flex:1;min-width:280px">
            <textarea name="note" rows={2} required placeholder="Or return it: what should the AI Analyst fix?"></textarea>
            <p style="margin:8px 0 0"><button class="ghost">Return with this note</button></p>
          </form>
        </div>
      </Section>
    )}

    {published && (
      <Section cls="s-chg" title="Reopen or withdraw this ruling">
        <form method="post" action={`/desk/rulings/${r.id}/reopen`}>
          <p class="muted" style="margin:0 0 8px">Write what is wrong or what the AI Analyst should check. Reopening sends your note to the AI Analyst as an answer: on its next run it redrafts this token following it, and the new draft comes back to you.</p>
          <textarea name="note" rows={3} required placeholder="What is wrong, or what should be checked again"></textarea>
          <p style="margin:8px 0 0;display:flex;gap:8px;flex-wrap:wrap">
            <button name="action" value="withdraw">Withdraw now and redraft</button>
            <button name="action" value="keep" class="ghost">Redraft, keep it public meanwhile</button>
            <button formaction={`/desk/rulings/${r.id}/withdraw`} class="ghost">Withdraw only</button>
          </p>
          <p class="muted" style="margin:8px 0 0">Withdrawing stops it being public at once and every client is told; the token's previous approved ruling, if any, applies again.</p>
        </form>
      </Section>
    )}

    {changes && (
      <Section cls="s-chg" title={previousPublished ? "Changes from the published ruling" : "Changes since the earlier ruling"} count={changes.length}>
        {changes.length === 0 ? <p class="empty">No answer changed.</p> : (
          <table id="changes">
            <thead><tr><th>Check</th><th>Before</th><th>Now</th><th>Source</th></tr></thead>
            <tbody>{changes.map((c) => <tr><td>{c.checkId}</td><td>{c.from ?? "—"}</td><td>{c.to ?? "—"}</td><td><AnySource source={c.source} /></td></tr>)}</tbody>
          </table>
        )}
      </Section>
    )}

    <Section cls="s-lib" title="Token details" hint="How clients match this token. Correct them here when a rename or contract change leaves one out of date; every change is kept with its note and clients are told.">
      <table class="kv" id="details">
        <tbody>
          <tr><td>SCCF id</td><td><code>{r.asset_id}</code></td></tr>
          <tr><td>Name</td><td>{r.name}</td></tr>
          <tr><td>Ticker</td><td>{r.ticker}</td></tr>
          <tr><td>CoinGecko id</td><td>{r.coingecko_id ? <code>{r.coingecko_id}</code> : <span class="muted">None</span>}</td></tr>
          <tr><td>CoinMarketCap id</td><td>{r.cmc_id ? <code>{r.cmc_id}</code> : <span class="muted">None</span>}</td></tr>
        </tbody>
      </table>
      <details style="margin-top:10px">
        <summary>Correct these details</summary>
        <DetailsForm r={r} />
      </details>
      {detailChanges.length > 0 && (
        <table style="margin-top:10px">
          <thead><tr><th>Date</th><th>Changed</th><th>From</th><th>To</th><th>Note</th></tr></thead>
          <tbody>{detailChanges.map((d) => (
            <tr><td>{String(d.at).slice(0, 10)}</td><td>{DETAIL_FIELDS[d.field as keyof typeof DETAIL_FIELDS] ?? d.field}</td>
              <td>{d.old_value ?? "—"}</td><td>{d.new_value ?? "—"}</td><td>{d.note}</td></tr>
          ))}</tbody>
        </table>
      )}
    </Section>

    <Section cls="s-lib" title="The AI Analyst's answers" count={checks.length}>
      <table>
        <thead><tr><th>Check</th><th>Answer</th><th>Evidence</th><th>Source</th></tr></thead>
        <tbody>
          {checks.map((c) => (
            <tr>
              <td><b>{c.check_id}</b>{c.question && <><br /><span class="muted">{c.question}</span></>}
                {c.wording_today ? <><br /><span class="muted" title="This ruling was written before question wording was kept with each ruling">(today's wording; the wording at the time was not recorded)</span></> : ""}</td>
              <td><span class={`ans ans-${c.answer}`}>{ANSWER_LABEL[c.answer] ?? c.answer}</span></td><td><RichText text={c.evidence} /></td>
              <td><AnySource source={c.source_url} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  </Layout>
);

export const CardPage = ({ r, card }: { r: Row; card: PublicCard }) => (
  <Layout title={`${r.name} (${r.ticker})`} active="/desk/tokens">
    <a class="back" href={`/desk/rulings/${r.id}`}>← Back to the draft</a>
    <Section cls="s-main" title="Public card">
      <p><Status status={card.statusLabel} big /></p>
      <p><b>{card.usageLine}</b></p>
      <table>
        <tbody>{card.tiles.map((t) => <tr><td>{t.title}</td><td class={t.result.replace(/ /g, "")}>{t.result}</td><td>{t.line}</td></tr>)}</tbody>
      </table>
      <h3>What you can do with it</h3>
      <table>
        <thead><tr><th>Hold</th><th>Buy and sell</th><th>Payments</th><th>Rewards or staking</th><th>Lend for a return</th><th>Provide liquidity</th></tr></thead>
        <tbody><tr><td>{card.activity.hold}</td><td>{card.activity.buySell}</td><td>{card.activity.payments}</td><td>{card.activity.rewards}</td><td>{card.activity.lend}</td><td>{card.activity.liquidity}</td></tr></tbody>
      </table>
      <p><i>{card.footer}</i></p>
    </Section>
    <Section cls="s-ret" title="Internal">
      <table class="kv">
        <tbody>
          <tr><td>Code</td><td><Status status={r.status} code={r.code} /></td></tr>
          <tr><td>Deciding check</td><td>{r.deciding_check}</td></tr>
          <tr><td>Confidence</td><td>{r.confidence}</td></tr>
          <tr><td>Asset</td><td>{r.asset_id}</td></tr>
        </tbody>
      </table>
    </Section>
  </Layout>
);

/** A donut of the approved results with a clickable legend that filters the list (counts and shares beside it). */
const StatusDonut = ({ total, parts }: { total: number; parts: { label: string; n: number; color: string }[] }) => {
  const R = 70, C = 2 * Math.PI * R;
  let offset = 0;
  const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0);
  return (
    <div class="chart">
      <svg class="donut" viewBox="0 0 180 180" role="img" aria-label={`${total} approved tokens by result`}>
        <circle cx="90" cy="90" r={R} fill="none" stroke="var(--line)" stroke-width="22" />
        {total > 0 && parts.filter((p) => p.n > 0).map((p) => {
          const len = (p.n / total) * C;
          const el = <circle cx="90" cy="90" r={R} fill="none" stroke={p.color} stroke-width="22" stroke-dasharray={`${len} ${C - len}`}
            stroke-dashoffset={String(-offset)} transform="rotate(-90 90 90)"><title>{`${p.label}: ${p.n} (${pct(p.n)}%)`}</title></circle>;
          offset += len;
          return el;
        })}
        <text x="90" y="88" text-anchor="middle" font-size="30" font-weight="700">{total}</text>
        <text x="90" y="110" text-anchor="middle" font-size="12" fill="var(--muted)">approved</text>
      </svg>
      <div class="legend-f">
        {parts.map((p) => (
          <button type="button" data-filter={p.label}>
            <span class="sw" style={`background:${p.color}`}></span>{p.label}<span class="n">{p.n}</span><span class="p">{pct(p.n)}%</span>
          </button>
        ))}
      </div>
    </div>
  );
};

/** Families of tables, so the Rulebook reads as a map rather than one long list. */
const FAMILIES: { name: string; keys: string[] }[] = [
  { name: "First, for every token", keys: ["ZERO", "ALL"] },
  { name: "Money-like tokens", keys: ["FIAT", "REWARD", "CRYPTO", "GOLD"] },
  { name: "Chains and staking", keys: ["NATIVE", "WRAP", "LST"] },
  { name: "Platforms", keys: ["EXCH", "RWA", "LAUNCH", "DM", "INDEX"] },
  { name: "Tokens you use", keys: ["UTIL", "GAME", "FAN", "SOCIAL", "NFT", "MEME", "AIR"] },
  { name: "Special structures", keys: ["DEBT", "INS", "STOCK"] },
];

/** Plain-language reference: steps, codes, each table drawn as a ladder of questions (from the live catalog), standing decisions. */
export const RulebookPage = ({ catalog }: { catalog: Catalog }) => {
  const has = (k: string) => (catalog.sections[k] ?? []).length > 0;
  const listed = new Set(FAMILIES.flatMap((f) => f.keys));
  const families = [...FAMILIES, { name: "Other tables", keys: Object.keys(SECTIONS).filter((k) => !listed.has(k)) }]
    .map((f) => ({ ...f, keys: f.keys.filter(has) })).filter((f) => f.keys.length > 0);
  const codeText = (text: string | null | undefined) => {
    const parts = String(text ?? "").split(/\b([HDRS][1-7])\b/);
    return parts.map((p, i) => (i % 2 === 1 && CODE_BY_ID[p]
      ? <a class="code" style="margin-left:0" href={`#code-${p}`} data-tip={`${p}: ${CODE_BY_ID[p].name}`}>{p}</a> : p));
  };
  const tone = (ifYes: string | null | undefined) => (outcomeStatus(ifYes ?? "") ?? "route").split(" ")[0];
  const steps: [string, string][] = [
    ["Is it an asset?", "The property (māl) test. No right or use: Haram, R7."],
    ["What type is it?", "By what it gives its holder: one of the tables below."],
    ["Core Shariah test", "The type's questions, in order. The first yes decides."],
    ["Rewards and use", "Rewards and airdrops are judged apart from the token."],
  ];
  return (
    <Layout title="Rulebook" active="/desk/rulebook">
      <p class="muted" style="margin-top:-6px">The SCCF criteria as the engine applies them today (Check Catalog v{catalog.version}). Each table's questions are asked in order; the first "yes" decides.</p>

      <Section cls="s-main" title="The four steps">
        <div class="steps">
          {steps.map(([t, d], i) => (
            <>
              {i > 0 && <div class="step-arrow" aria-hidden="true">➜</div>}
              <div class="step"><b>{t}</b><span>{d}</span></div>
            </>
          ))}
        </div>
      </Section>

      <Section cls="s-lib" title="Results and their codes" hint="Every ruling carries one code. Users never see codes; they see the result and a plain explanation.">
        <div class="codes">
          {CODES.map((c) => (
            <div class={`codecard cc-${c.status.split(" ")[0]}`} id={`code-${c.code}`}>
              <span class="cc">{c.code}</span><span class="nm">{c.name}</span>
              <p><span class={`badge ${c.status.split(" ")[0]}`}>{c.status}</span></p>
              <p>{c.when}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section cls="s-chg" title="The tables">
        <div class="howto">
          <span><i class="hstep">1</i> Read down, one question at a time</span>
          <span><span class="yes-out Haram">Yes ➜ result</span> stop here with this result</span>
          <span><b class="no">No ↓</b> go to the next question</span>
          <span><span class="judge" style="margin:0">Scholar decides</span> the AI Analyst asks you</span>
        </div>
        <div class="jump">
          {families.map((f) => (
            <div class="fam">
              <span class="fam-name">{f.name}</span>
              {f.keys.map((k) => (
                <a href={`#table-${k}`}>{SECTIONS[k]?.name ?? k}
                  <span class="mini">{catalog.sections[k].map((ch) => <i class={`d ${tone(ch.ifYes)}`}></i>)}</span>
                </a>
              ))}
            </div>
          ))}
        </div>
        {families.map((f) => (
          <>
            <h3 class="fam-head">{f.name}</h3>
            {f.keys.map((k) => {
              const checks = catalog.sections[k];
              return (
                <details class="type" id={`table-${k}`} open={k === "ZERO"}>
                  <summary>
                    <span class="t-name">{SECTIONS[k]?.name ?? k}</span>
                    <span class="mini" title="The possible results, in order">{checks.map((ch) => <i class={`d ${tone(ch.ifYes)}`} title={`${ch.id}: ${ch.ifYes ?? ""}`}></i>)}</span>
                    <small>{checks.length} {checks.length === 1 ? "question" : "questions"} · {SECTIONS[k]?.what ?? ""}</small>
                  </summary>
                  <div class="ladder">
                    {checks.map((ch, i) => {
                      const last = ch.question.startsWith("Otherwise");
                      return (
                        <div class={`rung${last ? " end" : ""}`}>
                          <div class="node"><span>{last ? "✓" : i + 1}</span>{i < checks.length - 1 && !/^Go on/.test(ch.ifYes ?? "") && <em class="no">No ↓</em>}</div>
                          <div class="q">
                            <small>{ch.id}</small>
                            <p>{ch.question}{ch.judgment && <span class="judge">Scholar decides</span>}</p>
                            {ch.ifNotFound && <p class="nf">If the fact cannot be found: {codeText(ch.ifNotFound)}</p>}
                          </div>
                          {ch.ifYes && <div class={`yes-out ${tone(ch.ifYes)}`}>{last ? "" : "Yes ➜ "}{codeText(ch.ifYes)}</div>}
                        </div>
                      );
                    })}
                  </div>
                </details>
              );
            })}
          </>
        ))}
      </Section>

      <Section cls="s-q" title="Standing decisions of the Shariah Scholar" hint="Rulings already made on recurring questions. The AI Analyst applies them without asking again.">
        <table class="kv"><tbody>{STANDING.map((s) => <tr><td>{s.topic}</td><td>{codeText(s.decision)}</td></tr>)}</tbody></table>
      </Section>
    </Layout>
  );
};

const chainNames = (json: string): string => {
  try { return (JSON.parse(json) as number[]).map((id) => SWAP_CHAINS.find((c) => c.chainId === id)?.name ?? String(id)).join(", "); }
  catch { return ""; }
};
const parsed = <T,>(json: string, fallback: T): T => { try { return JSON.parse(json) as T; } catch { return fallback; } };
const KIND: Record<string, string> = { bridged: "Bridged copy", wrapped: "Wrapped copy", wrapped_native: "Wrapped native coin", native: "Native coin on another chain (bridged)" };
const ANSWER: Record<string, string> = { yes: "Yes", no: "No", not_found: "Not found" };
const DECISION: Record<string, string> = { inherits: "Same as the original", own_ruling: "Needs its own ruling", returned: "Returned" };

/** Copy checks: does a bridged or wrapped token count as its original asset? The Scholar decides each one. */
export const CopiesPage = ({ waiting, decided, links = [] }: { waiting: Row[]; decided: Row[]; links?: Row[] }) => {
  const all = waiting;
  const testing = all.filter((k) => !k.check_verdict);
  waiting = all.filter((k) => k.check_verdict);
  const plain = waiting.filter((k) => suggestion(k as CheckFacts).outcome === "inherits").length;
  return (
    <Layout title="Copies" active="/desk/copies">
      <Section cls="s-q" num="1" title="Waiting for your decision" count={waiting.length}
        hint="A copy that is the same as its original shows the original's ruling on every chain. A copy whose backing differs, cannot be verified, or adds a feature needs its own ruling: the AI Analyst is then asked to review it as a separate token.">
        {plain > 0 && (
          <form method="post" action="/desk/copies/approve-suggested" style="margin:0 0 12px">
            <button class="approve" type="submit">✓ Approve all {plain} plainly the same as the original</button>{" "}
            <span class="muted">Backed by a bridge contract or the issuer, verifiable, no added feature. Custodial or unclear copies are left for you.</span>
          </form>
        )}
        {testing.length > 0 && <p class="muted">With the Checker first, nothing for you to do: {testing.map((k) => `${k.name} (${k.ticker})`).join(", ")}.</p>}
        {waiting.length === 0 ? <p class="empty">Nothing here.</p> : waiting.map((k) => {
          const sug = suggestion(k as CheckFacts);
          const addresses = parsed<{ chainId: number; address: string }[]>(k.addresses, []);
          const evidence = parsed<{ text: string; sourceUrl: string; accessedAt: string }[]>(k.evidence, []);
          return (
            <div class="card" id={`copy-${k.id}`}>
              <h3 style="margin-top:0">{k.name} ({k.ticker}) <span class="muted">· {KIND[k.kind] ?? k.kind} of {k.original_name} ({k.original_ticker}, {k.original_asset_id})</span></h3>
              <CheckDetails r={k} />
              <p><RichText text={k.summary} /></p>
              <table class="kv">
                <tbody>
                  <tr><td>Chains</td><td>{chainNames(k.chain_ids)}</td></tr>
                  <tr><td>Backing held by</td><td>{k.backing_held_by} ({k.backing_name})</td></tr>
                  <tr><td>Backing can be verified</td><td>{ANSWER[k.backing_verifiable] ?? k.backing_verifiable}</td></tr>
                  <tr><td>Adds a feature (such as yield)</td><td>{ANSWER[k.added_feature] ?? k.added_feature}</td></tr>
                  <tr><td>Addresses found (unchecked)</td><td>{addresses.map((a) => <div>{SWAP_CHAINS.find((c) => c.chainId === a.chainId)?.name ?? a.chainId}: <Address network={a.chainId} address={a.address} /></div>)}</td></tr>
                  <tr><td>Sources</td><td>{evidence.map((e) => <div><RichText text={e.text} /> <SourceLink url={e.sourceUrl} /> <span class="muted">{e.accessedAt}</span></div>)}</td></tr>
                  <tr><td>The facts point to</td><td><b>{sug.outcome === "inherits" ? "Same as the original" : sug.outcome === "own_ruling" ? "Its own ruling" : "Your judgment"}</b>: {sug.reason}</td></tr>
                </tbody>
              </table>
              <form method="post" action={`/desk/copies/${k.id}/decide`}>
                <textarea name="note" rows={2} placeholder="Note (required to return; optional otherwise)"></textarea>
                <p style="margin:10px 0 0">
                  <button class="approve" name="decision" value="inherits">✓ Same as the original</button>{" "}
                  <button class="ghost" name="decision" value="own_ruling">Needs its own ruling</button>{" "}
                  <input name="ownAssetId" placeholder="Its own SCCF id, if registered" size={24} />{" "}
                  <button class="ghost" name="decision" value="returned">Return</button>
                </p>
              </form>
            </div>
          );
        })}
      </Section>
      {links.length > 0 && (
        <Section cls="s-q" num="2" title="Wrapped tokens with their own ruling: confirm the original" count={links.length}
          hint="These tokens were ruled before the link to their original was stored. Once confirmed, each one follows its original's current ruling (the stricter of the two if it adds a feature).">
          {links.map((l) => (
            <div class="card">
              <h3 style="margin-top:0">{l.copy_name} ({l.copy_ticker}) <span class="muted">→ copy of {l.original_name} ({l.original_ticker}, {l.original_asset_id})</span></h3>
              <p><RichText text={l.note} /></p>
              <p class="muted">{l.has_feature ? "Adds a feature: it will take the stricter of its own ruling and the original's." : "No added feature: it will show the original's ruling."}</p>
              <form method="post" action={`/desk/wrap-links/${l.id}/decide`}>
                <textarea name="note" rows={1} placeholder="Note (required to reject)"></textarea>
                <p style="margin:10px 0 0">
                  <button class="approve" name="decision" value="confirmed">✓ Confirm</button>{" "}
                  <button class="ghost" name="decision" value="rejected">Reject</button>
                </p>
              </form>
            </div>
          ))}
        </Section>
      )}
      <Section cls="s-ret" title="Decided" count={decided.length}>
        {decided.length === 0 ? <p class="empty">Nothing here.</p> : (
          <table class="sortable">
            <thead><tr><th data-sortable>Copy</th><th data-sortable>Original</th><th data-sortable>Chains</th><th data-sortable>Backing</th><th data-sortable>Decision</th><th data-sortable>Date</th></tr></thead>
            <tbody>
              {decided.map((d) => (
                <tr>
                  <td>{d.name} ({d.ticker})<br /><span class="muted">{d.copy_id} · {KIND[d.kind] ?? d.kind}</span></td>
                  <td>{d.original_name}<br /><span class="muted">{d.original_asset_id}</span></td>
                  <td>{chainNames(d.chain_ids)}</td>
                  <td>{d.backing_held_by} ({d.backing_name})</td>
                  <td>{DECISION[d.decision] ?? d.decision}{d.own_asset_id && <><br /><span class="muted">{d.own_asset_id}</span></>}{d.note && <><br /><span class="muted">{d.note}</span></>}</td>
                  <td>{String(d.at).slice(0, 10)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </Layout>
  );
};

/** Every network name stored with contract addresses, and the swap chain (chainId) it maps to, if any. */
const TokenLink = ({ t }: { t: TokenRef }) => <><a href={`/desk/rulings/${t.rulingId}`}>{t.name} ({t.ticker})</a> <Status status={t.status} code={t.code} /></>;

/** Sends a published ruling back for a new draft without leaving the page: the same action as Reopen on the ruling's own page. */
const RedraftHere = ({ id, back }: { id: string; back: string }) => (
  <details style="margin-top:6px">
    <summary>Something is wrong</summary>
    <form method="post" action={`/desk/rulings/${id}/reopen`} style="margin-top:6px">
      <input type="hidden" name="back" value={back} />
      <textarea name="note" rows={2} required placeholder="What should the AI Analyst change or check?"></textarea>
      <p style="margin:6px 0 0;display:flex;gap:8px;flex-wrap:wrap">
        <button name="action" value="keep">Redraft, keep it public meanwhile</button>
        <button name="action" value="withdraw" class="ghost">Withdraw now and redraft</button>
      </p>
    </form>
  </details>
);

/** What the daily data check found, grouped by check, with the spot-check list. */
export const QualityPage = ({ v }: { v: QualityView }) => {
  const left = v.left;
  return (
    <Layout title="Data check" active="/desk/system">
      <a class="back" href="/desk/system">← System</a>
      <Section cls="s-main" title="Data check" hint="Every morning the engine looks over all published rulings. It only reports: nothing here changes a ruling. To correct one, open it and use Reopen, or Token details.">
        <p>{v.q ? <>Last run: <b>{dubaiTime(v.q.at)}</b> (Dubai), {v.q.rulings} published rulings.</> : "It has not run yet."}</p>
        <form method="post" action="/desk/quality/run"><button>Check now</button></form>
      </Section>
      <Section id="points" cls="s-q" num="1" title="Points for you" count={v.rows.length}
        hint="One row per token, with everything found about it. Two choices: “This is fine” (the points do not come back unless the token gets a new ruling), or send it back for a new draft.">
        {v.rows.length === 0 ? <p class="empty">Nothing here.</p> : (
          <table>
            <thead><tr><th>Token</th><th>What was found</th><th></th></tr></thead>
            <tbody>{v.rows.map((r) => (
              <tr>
                <td class="token">{r.tokens.map((t) => <div><TokenLink t={t} /></div>)}</td>
                <td>
                  {r.points.map((f) => <p style="margin:0 0 6px"><span class={CHECKS[f.check].level === "fix" ? "flag" : "muted"}>{CHECKS[f.check].title}</span><br />{f.detail} <span class="muted">{CHECKS[f.check].help}</span></p>)}
                  {r.tokens.length === 1 ? <RedraftHere id={r.tokens[0].rulingId} back="/desk/quality#points" />
                    : <span class="muted">If one of them is wrong, open it and send that one back.</span>}
                </td>
                <td class="acts"><form method="post" action="/desk/quality/decide" class="inline">
                  <input type="hidden" name="row" value={r.id} /><input type="hidden" name="back" value="/desk/quality#points" />
                  <button class="ghost" title="Records that you have seen these points and the ruling is right. The ruling does not change.">This is fine</button>
                </form></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Section>
      <Section id="spot" cls="s-ok" num="2" title="Your spot-check" count={left.length}
        hint="A fixed sample of older rulings, across the three results. Read each one here, or open it for the full review. Either button takes it off this list.">
        {!v.q || left.length === 0 ? <p class="empty">{v.q?.sample.length ? "All done." : "Nothing here."}</p> : (
          <table><tbody>{left.map((t) => (
            <tr>
              <td class="token"><TokenLink t={t} />
                {t.text && (
                  <details style="margin-top:6px">
                    <summary>Read the ruling</summary>
                    <p><b>What it is:</b> {t.text.what}</p><p><b>Why this ruling:</b> {t.text.why}</p><p><b>How to use it:</b> {t.text.how}</p>
                    {t.text.know && <p><b>Things to know:</b> {t.text.know}</p>}
                    {t.text.deciding && <p class="muted">Decided by the question: {t.text.deciding}</p>}
                  </details>
                )}
                <RedraftHere id={t.rulingId} back="/desk/quality#spot" /></td>
              <td class="acts"><form method="post" action="/desk/quality/decide" class="inline">
                <input type="hidden" name="spot" value={t.rulingId} /><input type="hidden" name="back" value="/desk/quality#spot" />
                <button class="approve">Looks right</button>
              </form></td>
            </tr>
          ))}</tbody></table>
        )}
      </Section>
      {v.handled.length > 0 && (
        <Section cls="s-wait" title="Nothing for you to do here" count={v.handled.length} hint="These points are already being dealt with elsewhere, and go away by themselves.">
          <ul>{v.handled.map((f) => <li>{f.tokens.map((t) => `${t.name} (${t.ticker})`).join(", ")}: {f.why}. <span class="muted">{CHECKS[f.check].title}.</span></li>)}</ul>
        </Section>
      )}
      {v.accepted.length > 0 && (
        <Section cls="s-ret" title="Already accepted by you" count={v.accepted.length}>
          <details><summary>Show</summary><ul>{v.accepted.map((f) => <li>{CHECKS[f.check].title}: {f.tokens.map((t) => `${t.name} (${t.ticker})`).join(", ")}</li>)}</ul></details>
        </Section>
      )}
    </Layout>
  );
};

export const NetworksPage = ({ rows }: { rows: Row[] }) => {
  const mapped = rows.filter((r) => r.chainId !== null);
  const other = rows.filter((r) => r.chainId === null);
  const chainName = (id: number) => SWAP_CHAINS.find((c) => c.chainId === id)?.name ?? String(id);
  const Table = ({ list, withChain }: { list: Row[]; withChain: boolean }) => (
    <table class="sortable">
      <thead><tr><th data-sortable>Name as stored</th>{withChain && <th data-sortable>Swap chain</th>}<th data-sortable>Addresses</th><th data-sortable>Tokens</th></tr></thead>
      <tbody>
        {list.map((r) => (
          <tr>
            <td>{r.network}</td>
            {withChain && <td>{chainName(r.chainId)} ({r.chainId})</td>}
            <td>{r.entries}</td><td>{r.tokens}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  return (
    <Layout title="Network names" active="/desk/system">
      <a class="back" href="/desk/system">← System</a>
      <Section cls="s-lib" title="Names that map to a swap chain" count={mapped.length}
        hint="These names are read as one of the six swap chains, and their addresses carry that chainId in the API.">
        {mapped.length === 0 ? <p class="empty">Nothing here.</p> : <Table list={mapped} withChain />}
      </Section>
      <Section cls="s-ret" title="Other networks" count={other.length}
        hint="Shown for display only, with no chainId. If a name here means one of the six swap chains, tell Claude so it can be added to the list of names.">
        {other.length === 0 ? <p class="empty">Nothing here.</p> : <Table list={other} withChain={false} />}
      </Section>
    </Layout>
  );
};

export const RulesPage = ({ rows }: { rows: Row[] }) => {
  const open = rows.filter((r) => !r.decision);
  const done = rows.filter((r) => r.decision);
  const Proposal = ({ r }: { r: Row }) => (
    <div class="card">
      <h3 style="margin-top:0">{r.title}</h3>
      {r.where_text && <p class="muted">{r.where_text}</p>}
      <table class="kv">
        <tbody>
          {r.current && <tr><td>Now</td><td>{r.current}</td></tr>}
          {r.proposed && <tr><td>Proposed</td><td>{r.proposed}</td></tr>}
          {r.reason && <tr><td>Why</td><td>{r.reason}</td></tr>}
          {r.affects && <tr><td>Tokens affected</td><td>{r.affects}</td></tr>}
          {r.decision && <tr><td>Your decision</td><td><b>{r.decision}</b>{r.note ? ` (${r.note})` : ""} · {r.applied ? "Applied" : "Not yet applied"}</td></tr>}
        </tbody>
      </table>
      {!r.decision && (
        <form method="post" action={`/desk/rules/${r.id}/decide`}>
          <textarea name="note" rows={2} placeholder="Note (optional)"></textarea>
          <p style="margin:10px 0 0">
            <button class="approve" name="decision" value="approved">✓ Approve</button>{" "}
            <button class="ghost" name="decision" value="rejected">Reject</button>
          </p>
        </form>
      )}
    </div>
  );
  return (
    <Layout title="Rule change requests" active="/desk/rulebook">
      <a class="back" href="/desk/rulebook">← Rulebook</a>
      <Section cls="s-q" num="1" title="Waiting for your decision" count={open.length}
        hint="Changes to the Decision Tables. Once you approve one, Claude applies the exact proposed wording and re-checks the tokens it affects.">
        {open.length === 0 ? <p class="empty">Nothing here.</p> : open.map((r) => <Proposal r={r} />)}
      </Section>
      <Section cls="s-ret" title="Decided" count={done.length}>
        {done.length === 0 ? <p class="empty">Nothing here.</p> : done.map((r) => <Proposal r={r} />)}
      </Section>
    </Layout>
  );
};

export const ListPage = ({ title, cols, rows, active }: { title: string; cols: string[]; rows: Row[]; active?: string }) => (
  <Layout title={title} active={active}>
    <table>
      <thead><tr>{cols.map((c) => <th>{c}</th>)}</tr></thead>
      <tbody>{rows.map((r) => <tr>{cols.map((c) => <td>{String(r[c] ?? "")}</td>)}</tr>)}</tbody>
    </table>
    {rows.length === 0 && <p class="empty">Nothing here.</p>}
  </Layout>
);

export const QuestionsPage = ({ open, answered }: { open: Row[]; answered: Row[] }) => (
  <Layout title="Questions" active="/desk/questions">
    <Section cls="s-q" num="1" title="Waiting for your answer" count={open.filter((q) => !withChecker(q)).length}>
      {open.some(withChecker) && <p class="muted">With the Checker first, nothing for you to do: {open.filter(withChecker).map((q) => q.asset_name).join(", ")}.</p>}
      {open.every(withChecker) ? <p class="empty">Nothing here.</p> : open.filter((q) => !withChecker(q)).map((q) => <QuestionBox q={q} />)}
    </Section>
    <Section cls="s-ret" title="Answered" count={answered.length}>
      {answered.length === 0 ? <p class="empty">Nothing here.</p> : (
        <table>
          <thead><tr><th>Token</th><th>Question</th><th>Your answer</th><th>Answered</th><th>Acted on by the AI Analyst</th></tr></thead>
          <tbody>
            {answered.map((q) => (
              <tr>
                <td class="token">{q.asset_name ?? q.asset_id}</td><td>{q.question}</td><td><b>{q.answer}</b></td>
                <td>{String(q.answered_at ?? "").slice(0, 10)}</td>
                <td>{q.applied ? <span class="same">Yes</span> : <span class="flag">Not yet</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  </Layout>
);

export const KeysPage = ({ clients, newKey, name }: { clients: Row[]; newKey?: string; name?: string }) => (
  <Layout title="API keys" active="/desk/keys">
    {newKey && (
      <div class="note">
        <p>Key for <b>{name}</b>. Copy it now and send it to the client securely: it is shown only this once.</p>
        <p class="key">{newKey}</p>
      </div>
    )}
    <Section cls="s-main" title="Create a key">
      <form method="post" action="/desk/keys">
        <label>Client name <input name="name" required /></label>
        <p><label><input type="checkbox" name="preliminary" /> May see preliminary rulings</label></p>
        <button>Create key</button>
      </form>
    </Section>
    <Section cls="s-lib" title="Clients" count={clients.length}>
      {clients.length === 0 ? <p class="empty">Nothing here.</p> : (
        <table>
          <thead><tr><th>Client</th><th>Preliminary</th><th>Created</th><th>Last used</th><th>Requests today</th><th>Revoked</th><th></th></tr></thead>
          <tbody>
            {clients.map((c) => (
              <tr>
                <td>{c.name}</td><td>{c.preliminary ? "Yes" : "No"}</td><td>{String(c.created_at).slice(0, 10)}</td>
                <td>{c.last_used_at ? String(c.last_used_at).slice(0, 16).replace("T", " ") : <span class="muted">Never</span>}</td>
                <td>{c.requests_today}</td><td>{c.revoked_at ?? ""}</td>
                <td>{!c.revoked_at && <form class="inline" method="post" action={`/desk/keys/${c.id}/revoke`}><button class="ghost">Revoke</button></form>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  </Layout>
);

// ---------------------------------------------------------------------------------------------------------------------
// The Inbox (redesign step 2, 22 December 2026): the one place for decisions. One item at a time, everything needed to
// decide beside it, and the same actions as before. What is still with the AI Analyst or the Checker only counts here.

export type InboxKind = "question" | "draft" | "copy" | "link" | "point" | "spot" | "rule";
export interface InboxItem { key: string; kind: InboxKind; name: string; ticker: string; row: Row }
export interface InboxDraft { r: Row; checks: Row[]; decidingText: string | null; publicText: Row | null; networks: Row[] }

const KIND_LABEL: Record<InboxKind, string> = {
  question: "A question", draft: "A draft", copy: "A copy", link: "A wrapped token", point: "Data check", spot: "Spot-check", rule: "A rule change",
};
const KIND_ICON: Record<InboxKind, string> = { question: "?", draft: "✎", copy: "⧉", link: "⧉", point: "!", spot: "✓", rule: "§" };

const monogram = (ticker: string) => (ticker || "?").replace(/[^\p{L}\p{N}]/gu, "").slice(0, 4).toUpperCase() || "?";
const Coin = ({ ticker, status, size = 48 }: { ticker: string; status?: string | null; size?: number }) => {
  const m = monogram(ticker);
  return <span class={`coin ${String(status ?? "").split(" ")[0]}`} style={`--s:${size}px;font-size:${Math.round(size * (m.length >= 4 ? 0.24 : m.length === 3 ? 0.28 : 0.32))}px`} aria-hidden="true">{m}</span>;
};

/** The decision buttons for a draft: approve, or send back with a note. Nothing else is needed here. */
const DraftActions = ({ r, back }: { r: Row; back: string }) => (
  <div class="decide">
    <form method="post" action={`/desk/rulings/${r.id}/approve`} class="grow">
      <input type="hidden" name="back" value={back} />
      <button class="big-go">✓ Publish as {r.status}</button>
    </form>
    <details class="grow">
      <summary class="big-ghost">↩ Send back</summary>
      <form method="post" action={`/desk/rulings/${r.id}/return`} style="margin-top:10px">
        <input type="hidden" name="back" value={back} />
        <label class="field">What should change? <textarea name="note" rows={3} required></textarea></label>
        <p style="margin:8px 0 0"><button class="ghost">Send the note to the AI Analyst</button></p>
      </form>
    </details>
  </div>
);

const PublicText = ({ status, t, title = "What users will read" }: { status: string; t: Row | null; title?: string }) => t ? (
  <div class={`users-read u-${status.split(" ")[0]}`}>
    <p class="ur-head"><span>{title}</span><b>{status}</b></p>
    <div class="ur-body">
      {t.usage_line && <p><b>{t.usage_line}</b></p>}
      <p><span class="muted">What it is:</span> {t.what}</p>
      <p><span class="muted">Why this ruling:</span> {t.why}</p>
      <p><span class="muted">How to use it:</span> {t.how}</p>
      {t.know && <p><span class="muted">Things to know:</span> {t.know}</p>}
    </div>
  </div>
) : null;

const DraftDecision = ({ d }: { d: InboxDraft }) => {
  const { r, checks, decidingText, publicText } = d;
  const before = r.pub_status ? { s: r.pub_status, c: r.pub_code, l: "Users see now" } : r.old_status ? { s: r.old_status, c: r.old_code, l: "Old system" } : null;
  return (
    <>
      <div class="ib-compare">
        <div><span class="muted">{before?.l ?? "Users see now"}</span>{before ? <Status status={before.s} code={before.c} big /> : <span class="muted big-note">Not rated yet</span>}</div>
        <span class="arrow" aria-hidden="true">→</span>
        <div><span class="muted">New ruling</span><Status status={r.status} code={r.code} big /></div>
      </div>
      <ChangedFacts r={r} />
      <Briefing json={r.briefing ?? null} status={r.status} />
      <Certainty r={r} />
      <div class="ib-panel"><CheckDetails r={r} /></div>
      <CheckYourself places={checks.map((c) => ({ url: c.source_url, lookFor: c.evidence ?? undefined }))} coingeckoId={r.coingecko_id} />
      <PublicText status={r.status} t={publicText} />
      <HowReached r={r} checks={checks} decidingText={decidingText} />
      <DraftActions r={r} back="/desk/inbox" />
    </>
  );
};

const CopyDecision = ({ k }: { k: Row }) => {
  const sug = suggestion(k as CheckFacts);
  const addresses = parsed<{ chainId: number; address: string }[]>(k.addresses, []);
  const evidence = parsed<{ text: string; sourceUrl: string; accessedAt: string }[]>(k.evidence, []);
  const yes = (v: string) => <span class={`ans ans-${v === "yes" ? "no" : v === "no" ? "yes" : "not_found"}`}>{ANSWER[v] ?? v}</span>;
  return (
    <>
      <div class="ib-compare">
        <div><span class="muted">Original</span><b>{k.original_name}</b></div>
        <span class="arrow" aria-hidden="true">⧉</span>
        <div><span class="muted">{KIND[k.kind] ?? k.kind}</span><b>{k.name}</b><span class="muted">{chainNames(k.chain_ids)}</span></div>
      </div>
      <p class="lead"><RichText text={k.summary} /></p>
      <ul class="facts">
        <li><span>Backing held by</span><b>{k.backing_held_by} ({k.backing_name})</b></li>
        <li><span>Anyone can verify the backing</span>{yes(k.backing_verifiable === "yes" ? "yes" : k.backing_verifiable)}</li>
        <li><span>Adds a feature, such as yield</span><span class={`ans ans-${k.added_feature === "no" ? "no" : "yes"}`}>{ANSWER[k.added_feature] ?? k.added_feature}</span></li>
        <li><span>The facts point to</span><b>{sug.outcome === "inherits" ? "Same as the original" : sug.outcome === "own_ruling" ? "Its own ruling" : "Your judgment"}</b></li>
      </ul>
      <p class="muted">{sug.reason}</p>
      <div class="ib-panel"><CheckDetails r={k} /></div>
      <div class="own-check"><p class="lbl">Check it yourself</p><ul>
        {evidence.map((e) => <li><SourceLink url={e.sourceUrl} /><span><RichText text={e.text} /></span></li>)}
        {addresses.map((a) => <li><Address network={a.chainId} address={a.address} /><span>{SWAP_CHAINS.find((c) => c.chainId === a.chainId)?.name ?? a.chainId}</span></li>)}
      </ul></div>
      <form method="post" action={`/desk/copies/${k.id}/decide`} class="decide-form">
        <input type="hidden" name="back" value="/desk/inbox" />
        <div class="decide">
          <button class="big-go grow" name="decision" value="inherits">✓ Same as the original</button>
          <button class="big-ghost grow" name="decision" value="own_ruling">Needs its own ruling</button>
        </div>
        <details class="ib-more"><summary>Send back, or name its own SCCF id</summary>
          <label class="field">Note (required to send back) <textarea name="note" rows={2}></textarea></label>
          <label class="field">Its own SCCF id, if it already has one <input name="ownAssetId" /></label>
          <p style="margin:8px 0 0"><button class="ghost" name="decision" value="returned">↩ Send back to the AI Analyst</button></p>
        </details>
      </form>
    </>
  );
};

const LinkDecision = ({ l }: { l: Row }) => (
  <>
    <div class="ib-compare">
      <div><span class="muted">Original</span><b>{l.original_name}</b></div>
      <span class="arrow" aria-hidden="true">⧉</span>
      <div><span class="muted">Wrapped token</span><b>{l.copy_name}</b></div>
    </div>
    <p class="lead"><RichText text={l.note} /></p>
    <p class="muted">{l.has_feature ? "It adds a feature, so it will take the stricter of its own ruling and the original's." : "It adds nothing, so it will show the original's ruling."}</p>
    <form method="post" action={`/desk/wrap-links/${l.id}/decide`}>
      <input type="hidden" name="back" value="/desk/inbox" />
      <div class="decide">
        <button class="big-go grow" name="decision" value="confirmed">✓ Yes, it is a copy of {l.original_name}</button>
        <details class="grow"><summary class="big-ghost">No</summary>
          <label class="field" style="margin-top:10px">Why not? <textarea name="note" rows={2} required></textarea></label>
          <p style="margin:8px 0 0"><button class="ghost" name="decision" value="rejected">Reject the link</button></p>
        </details>
      </div>
    </form>
  </>
);

const PointDecision = ({ p }: { p: Row }) => (
  <>
    <div class="ib-tokens">{p.tokens.map((t: TokenRef) => (
      <div class="ib-token"><Coin ticker={t.ticker} status={t.status} size={64} /><b>{t.name}</b><span class="muted">{t.ticker}</span><Status status={t.status} code={t.code} />
        <a class="src" href={`/desk/rulings/${t.rulingId}`}>Open the ruling</a></div>
    ))}</div>
    <ul class="facts">{p.points.map((f: any) => <li><span class={CHECKS[f.check as keyof typeof CHECKS].level === "fix" ? "flag" : "muted"}>{CHECKS[f.check as keyof typeof CHECKS].title}</span><b>{f.detail}</b></li>)}</ul>
    <p class="muted">{p.points.map((f: any) => CHECKS[f.check as keyof typeof CHECKS].help).filter((x: string, i: number, a: string[]) => a.indexOf(x) === i).join(" ")}</p>
    <div class="decide">
      <form method="post" action="/desk/quality/decide" class="grow">
        <input type="hidden" name="row" value={p.id} /><input type="hidden" name="back" value="/desk/inbox" />
        <button class="big-go">✓ This is fine</button>
      </form>
      {p.tokens.length === 1 ? <div class="grow"><RedraftHere id={p.tokens[0].rulingId} back="/desk/inbox" /></div>
        : <p class="muted grow">If one of them is wrong, open it and send that one back.</p>}
    </div>
  </>
);

const SpotDecision = ({ t }: { t: Row }) => (
  <>
    <div class="ib-compare"><div><span class="muted">Published</span><Status status={t.status} code={t.code} big /></div></div>
    {t.text && <PublicText status={t.status} t={t.text} />}
    {t.text?.deciding && <p class="muted">Decided by the question: {t.text.deciding}</p>}
    <div class="decide">
      <form method="post" action="/desk/quality/decide" class="grow">
        <input type="hidden" name="spot" value={t.rulingId} /><input type="hidden" name="back" value="/desk/inbox" />
        <button class="big-go">✓ Looks right</button>
      </form>
      <div class="grow"><RedraftHere id={t.rulingId} back="/desk/inbox" /></div>
    </div>
  </>
);

const RuleDecision = ({ r }: { r: Row }) => (
  <>
    {r.current && <div class="ib-panel"><p class="muted">Now</p><p>{r.current}</p></div>}
    <div class="ib-panel"><p class="muted">Proposed</p><p><b>{r.proposed}</b></p></div>
    <ul class="facts">
      {r.where_text && <li><span>Where</span><div>{r.where_text}</div></li>}
      {r.reason && <li><span>Why</span><div>{r.reason}</div></li>}
      {r.affects && <li><span>Tokens affected</span><div>{r.affects}</div></li>}
    </ul>
    <form method="post" action={`/desk/rules/${r.id}/decide`}>
      <input type="hidden" name="back" value="/desk/inbox" />
      <label class="field">Note (optional) <textarea name="note" rows={2}></textarea></label>
      <div class="decide">
        <button class="big-go grow" name="decision" value="approved">✓ Approve the change</button>
        <button class="big-ghost grow" name="decision" value="rejected">Reject</button>
      </div>
    </form>
  </>
);

export const InboxPage = ({ items, selected, draft, onTheWay, health, matching = [] }: {
  items: InboxItem[]; selected: InboxItem | null; draft: InboxDraft | null; matching?: { name: string }[];
  onTheWay: { checker: number; copies: number; analyst: number; nextRun: string }; health: Health | null;
}) => {
  const n = items.length, ring = 2 * Math.PI * 30;
  const what = selected && (selected.kind === "question" ? selected.row.question : selected.kind === "draft" ? "Do you agree with this ruling?"
    : selected.kind === "copy" ? `Should it follow the ruling of ${selected.row.original_name}?` : selected.kind === "link" ? `Is it a copy of ${selected.row.original_name}?`
    : selected.kind === "rule" ? "Do you approve this change to the rulebook?" : selected.kind === "point" ? (selected.row.tokens.length > 1 ? "The data check found these together. Is everything right?" : "The data check found this. Is the ruling right?")
    : "Does this published ruling look right?");
  return (
    <Layout title="Inbox" active="/desk/inbox">
      <div class="inbox">
        <aside class="ib-list" aria-label="Waiting for your decision">
          <div class="ib-sum">
            <svg width="72" height="72" viewBox="0 0 72 72" role="img" aria-label={`${n} waiting`}>
              <circle cx="36" cy="36" r="30" fill="none" stroke="var(--line)" stroke-width="8" />
              <circle cx="36" cy="36" r="30" fill="none" stroke="var(--brand)" stroke-width="8" stroke-linecap="round" stroke-dasharray={`${n ? ring : 0.01} ${ring}`} transform="rotate(-90 36 36)" />
              <text x="36" y="44" text-anchor="middle" font-size="22" font-weight="700" fill="var(--ink)">{n}</text>
            </svg>
            <b>{n === 0 ? "Nothing waiting" : n === 1 ? "decision for you" : "decisions for you"}</b>
          </div>
          {items.map((it) => (
            <a class={`ib-item${it.key === selected?.key ? " on" : ""}`} href={`/desk/inbox?item=${encodeURIComponent(it.key)}`} aria-current={it.key === selected?.key ? "page" : undefined}>
              <Coin ticker={it.ticker} status={it.kind === "draft" ? it.row.status : null} />
              <span class="t"><b>{it.name}</b><span class="muted">{KIND_LABEL[it.kind]}</span></span>
              <span class="k" aria-hidden="true">{KIND_ICON[it.kind]}</span>
            </a>
          ))}
          {matching.length > 1 && (
            <form method="post" action="/desk/approve-matching" class="ib-many">
              <input type="hidden" name="back" value="/desk/inbox" />
              <details><summary>{matching.length} drafts only confirm the earlier result</summary><p class="muted">{matching.map((m) => m.name).join(", ")}. Same result as before, High confidence, passed by the Checker.</p></details>
              <button class="big-go">✓ Approve these {matching.length}</button>
            </form>
          )}
          <p class="ib-way-h">On the way to you</p>
          <div class="ib-way">
            <a href="/desk/tokens#checker"><b>{onTheWay.checker}</b><span>with the Checker</span></a>
            <a href="/desk/tokens#analyst"><b>{onTheWay.analyst}</b><span>with the AI Analyst</span></a>
          </div>
          {onTheWay.copies > 0 && <p class="muted" style="margin:10px 0 0">The Checker also has {onTheWay.copies} {onTheWay.copies === 1 ? "copy" : "copies"} to test.</p>}
          <p class="muted" style="margin:10px 0 0">The AI Analyst runs next {onTheWay.nextRun}.</p>
          {health && health.level !== "green" && <p style="margin:10px 0 0"><a class="flag" href="/desk/system">The engine needs a look: see System</a></p>}
        </aside>
        <section class="ib-main">
          {!selected ? (
            <div class="ib-empty"><img src={NAJM_STAR} alt="" width="120" height="117" /><h2>All done for now</h2><p class="muted">New items arrive after the night runs.</p></div>
          ) : (
            <>
              <div class="ib-head">
                <Coin ticker={selected.ticker} status={selected.kind === "draft" ? selected.row.status : null} size={72} />
                <div class="grow"><h2>{selected.name}</h2><span class="muted">{KIND_LABEL[selected.kind]}{selected.ticker && selected.kind !== "rule" ? ` · ${selected.ticker}` : ""}</span></div>
                {(selected.kind === "draft" || selected.kind === "question") && selected.row.asset_id && <a class="src" href={`/desk/tokens/${selected.row.asset_id}`}>The token's record</a>}
              </div>
              {selected.kind === "question" ? <QuestionBox q={selected.row} back="/desk/inbox" /> : (
                <>
                  <p class="ib-ask">{what}</p>
                  {selected.kind === "draft" && draft ? <DraftDecision d={draft} />
                    : selected.kind === "copy" ? <CopyDecision k={selected.row} />
                    : selected.kind === "link" ? <LinkDecision l={selected.row} />
                    : selected.kind === "rule" ? <RuleDecision r={selected.row} />
                    : selected.kind === "point" ? <PointDecision p={selected.row} />
                    : selected.kind === "spot" ? <SpotDecision t={selected.row} /> : null}
                </>
              )}
            </>
          )}
        </section>
      </div>
    </Layout>
  );
};

// ---------------------------------------------------------------------------------------------------------------------
// Tokens and System (redesign step 3, 22 December 2026).

const STAGE: Record<Stage, { label: string; step: number }> = {
  you: { label: "Waiting for you", step: 3 }, checker: { label: "With the Checker", step: 2 }, analyst: { label: "With the AI Analyst", step: 1 },
  published: { label: "Published", step: 4 }, none: { label: "Not rated", step: 0 },
};
/** Where a token is on its way: AI Analyst, Checker, you, published. */
const StageMark = ({ stage }: { stage: Stage }) => <span class={`stg g-${stage}`}><i style={`--p:${STAGE[stage].step * 25}%`}></i>{STAGE[stage].label}</span>;

export const TokensPage = ({ rows }: { rows: TokenRow[] }) => {
  const result = (s: string) => rows.filter((r) => r.status === s).length, at = (s: Stage) => rows.filter((r) => r.stage === s).length;
  const Tile = ({ f, n, label, c, icon }: { f: string; n: number; label: string; c: string; icon: string }) => (
    <button type="button" class={`ftile ${c}`} data-filter={f} aria-label={`Show only: ${label}`}><span class="i" aria-hidden="true">{icon}</span><span><b>{n}</b>{label}</span></button>
  );
  return (
    <Layout title="Tokens" active="/desk/tokens">
      <p class="muted" style="margin:0 0 12px">Every token, once. Press a box to show only those; press it again to show all.</p>
      <div class="ftiles five" aria-label="Published result">
        <Tile f="screened" n={rows.filter((r) => r.status).length} label="Tokens screened" c="Total" icon="Σ" />
        <Tile f="Halal" n={result("Halal")} label="Halal" c="Halal" icon="✓" /><Tile f="Doubtful" n={result("Doubtful")} label="Doubtful" c="Doubtful" icon="?" />
        <Tile f="Haram" n={result("Haram")} label="Haram" c="Haram" icon="✕" /><Tile f="Check the company" n={result("Check the company")} label="Check the company" c="Check" icon="⌕" />
      </div>
      <div class="ftiles small" aria-label="Stage">
        {(["you", "checker", "analyst"] as Stage[]).map((s) => <Tile f={s} n={at(s)} label={STAGE[s].label} c="" icon={s === "you" ? "!" : s === "checker" ? "✓" : "✎"} />)}
      </div>
      <section class="section s-lib">
        <div class="body">
          <div class="libbar">
            <input id="lib-search" type="search" placeholder="Search by name or ticker, e.g. Bitcoin or BTC" aria-label="Search by name or ticker" autocomplete="off" />
            <span id="lib-shown" class="muted"></span>
          </div>
          <table class="sortable" id="lib-table" data-page-size="50">
            <thead><tr><th data-sortable>Token</th><th data-sortable>Users see</th><th data-sortable>Stage</th><th></th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr data-status={r.status ?? ""} data-stage={r.stage}>
                  <td data-sort={r.name.toLowerCase()}><span class="tk"><Coin ticker={r.ticker} status={r.status} size={42} /><span><a href={`/desk/tokens/${r.id}`}>{r.name}</a><small>{r.ticker} · {r.id}</small></span></span></td>
                  <td data-sort={r.status ? resultKey(r.status, r.code) : "9"}>{r.status ? <Status status={r.status} code={r.code} /> : <span class="muted">Not rated yet</span>}</td>
                  <td data-sort={String(STAGE[r.stage].step)}><StageMark stage={r.stage} /></td>
                  <td class="acts">{r.item ? <a class="act-go" href={`/desk/inbox?item=${encodeURIComponent(r.item)}`}>Decide</a> : <a class="act-open" href={`/desk/tokens/${r.id}`}>Open</a>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div id="lib-pager" class="pager"></div>
        </div>
      </section>
    </Layout>
  );
};

const STORY_ICON: Record<StoryLine["kind"], string> = { published: "✓", draft: "✎", checked: "✓", returned: "↩", question: "?", answer: "✓", withdrawn: "✕", details: "i" };
const Story = ({ lines }: { lines: StoryLine[] }) => (
  <ol class="story">{lines.map((l) => (
    <li class={`k-${l.kind}`}>
      <span class="i" aria-hidden="true">{STORY_ICON[l.kind]}</span>
      <div><b>{l.title}</b>{l.status && <> <Status status={l.status} code={l.code} /></>}
        {l.text && <p><RichText text={l.text.length > 320 ? `${l.text.slice(0, 317).trimEnd()}…` : l.text} /></p>}
        {l.rulingId && (l.kind === "draft" || l.kind === "published") && <a class="src" href={`/desk/rulings/${l.rulingId}`}>Read it in full</a>}</div>
      <time>{/[T ]\d\d:/.test(l.at ?? "") ? dubaiTime(l.at) : l.at}</time>
    </li>
  ))}</ol>
);

/** One token: what users see, what happened to it, and what can be changed. */
export const TokenPage = ({ t, a, story, text, networks, copies }: { t: TokenRow; a: Row; story: StoryLine[]; text: Row | null; networks: Row[]; copies: Row[] }) => {
  const SHOWN = 8, here = `/desk/tokens/${t.id}`;
  return (
    <Layout title="Token record" active="/desk/tokens">
      <a class="back" href="/desk/tokens">← All tokens</a>
      <div class="tk-head">
        <Coin ticker={t.ticker} status={t.status} size={96} />
        <div class="grow"><h2>{t.name}</h2><span class="muted">{t.ticker} · {t.id}</span><p style="margin:8px 0 0"><StageMark stage={t.stage} /></p></div>
        <div>{t.status ? <Status status={t.status} code={t.code} big /> : <span class="muted big-note">Not rated yet</span>}</div>
      </div>
      {t.item && <p><a class="big-go as-link" href={`/desk/inbox?item=${encodeURIComponent(t.item)}`}>This token waits for you: decide it in the Inbox</a></p>}
      <div class="tk-cols">
        <section>
          <h2>Its story so far</h2>
          {story.length === 0 ? <p class="muted">Nothing yet. The AI Analyst has not reviewed it.</p> : <Story lines={story.slice(0, SHOWN)} />}
          {story.length > SHOWN && <details class="ib-more"><summary>Show {story.length - SHOWN} older</summary><Story lines={story.slice(SHOWN)} /></details>}
        </section>
        <section>
          <h2>What users see now</h2>
          {t.status && text ? <PublicText status={t.status} t={text} title="Published" /> : <p class="muted">{t.status ? "This older ruling has no text for users yet." : "Nothing is published for this token."}</p>}
          {t.rulingId && <p class="tk-btns"><a class="act-open" href={`/desk/rulings/${t.rulingId}`}>Evidence and full review</a>
            {a.coingecko_id && <a class="act-open" href={`https://www.coingecko.com/en/coins/${a.coingecko_id}`} target="_blank" rel="noopener noreferrer">CoinGecko ↗</a>}</p>}
          <details class="ib-more"><summary>Chains and addresses ({networks.length})</summary>
            {networks.length === 0 ? <p class="muted">None recorded.</p> : <table class="kv"><tbody>{networks.map((n) => <tr><td>{n.network}</td><td><Address network={n.network} address={n.address} /></td></tr>)}</tbody></table>}
          </details>
          {copies.length > 0 && <details class="ib-more"><summary>Copies on other chains ({copies.length})</summary>
            <table class="kv"><tbody>{copies.map((k) => <tr><td>{k.name} ({k.ticker})</td><td>{chainNames(k.chain_ids)}: {DECISION[k.decision] ?? "waiting"}</td></tr>)}</tbody></table>
          </details>}
          <details class="ib-more" id="details"><summary>Fix its name, ticker or CoinGecko id</summary>
            <p class="muted">Changed at once. The review is not redone.</p>
            <DetailsForm r={{ ...a, asset_id: t.id }} back={`${here}#details`} />
          </details>
          {t.rulingId && t.stage === "published" && (
            <details class="ib-more"><summary>Change this ruling</summary>
              <form method="post" action={`/desk/rulings/${t.rulingId}/reopen`}>
                <input type="hidden" name="back" value={here} />
                <label class="field">What is wrong, or what should be checked again? <textarea name="note" rows={3} required></textarea></label>
                <p class="tk-btns"><button name="action" value="keep">Review it again, keep it public meanwhile</button>
                  <button name="action" value="withdraw" class="ghost">Withdraw it now and review again</button></p>
                <p class="muted">Withdrawing takes effect at once, and every client is told.</p>
              </form>
            </details>
          )}
        </section>
      </div>
    </Layout>
  );
};

const RUNS: { id: string; time: string; name: string }[] = [
  { id: "analyst", time: "02:00", name: "AI Analyst" }, { id: "draftcheck", time: "04:41", name: "Checker" }, { id: "job", time: "07:17", name: "Nightly job" },
  { id: "backup", time: "07:17", name: "Backup" }, { id: "data", time: "08:02", name: "Data check" },
];
const LEVEL_WORD = { green: "On time", amber: "Needs a look", red: "Problem" } as const;
const LEVEL_ICON = { green: "✓", amber: "!", red: "✕" } as const;

export const SystemPage = ({ h, alertTest, progress, fastLane, asked, rules }: {
  h: Health; alertTest: { kind: string; why: string } | null; progress: WaveProgress | null; fastLane: number; asked: Row[]; rules: number;
}) => {
  const by = new Map(h.checks.map((c) => [c.id, c]));
  const usage = by.get("usage")?.reason ?? "";
  // "(19%)" after each figure of the usage line, in its fixed order.
  const pcts = [...usage.matchAll(/\((<?\d+)%\)/g)].map((m) => Number(m[1].replace("<", "")));
  const bars = pcts.length >= 3 ? [["Reading", pcts[0], "of the daily limit"], ["Writing", pcts[1], "of the daily limit"], ["Storage", pcts[2], "of the space"]] as const : null;
  return (
    <Layout title="System" active="/desk/system">
      <div class={`sys h-${h.level}`} id="health">
        <span class="i" aria-hidden="true">{LEVEL_ICON[h.level]}</span>
        <div class="grow"><h2>{h.level === "green" ? "Everything is working" : LEVEL_TEXT[h.level]}</h2><span>Checked {dubaiTime(h.checkedAt)} (Dubai). If something breaks, you get an email.</span></div>
        <form method="post" action="/desk/health/check"><input type="hidden" name="back" value="/desk/system" /><button>Check now</button></form>
        <form method="post" action="/desk/alert/test"><input type="hidden" name="back" value="/desk/system" /><button class="ghost">Send a test email</button></form>
      </div>
      {alertTest && <p class={alertTest.kind === "sent" ? "" : "flag"}>{alertTest.kind === "sent" ? "Test email sent. Check your inbox and spam folder."
        : `Test email not sent: ${alertTest.kind === "skipped" ? "the Brevo key or sender address is not set in Cloudflare yet." : `Brevo refused it (${alertTest.why}).`}`}</p>}
      {h.checks.some((c) => c.level !== "green") && <ul class="facts">{h.checks.filter((c) => c.level !== "green").map((c) => <li><span class="flag">{c.label}</span><div>{c.reason}</div></li>)}</ul>}

      <h2>Every night</h2>
      <ol class="runs">{RUNS.map((r) => { const c = by.get(r.id); const l = c?.level ?? "amber"; return (
        <li class={`h-${l}`} title={c?.reason ?? "No result yet"}><b>{r.time}</b><span>{r.name}</span><em><span aria-hidden="true">{LEVEL_ICON[l]}</span> {c ? LEVEL_WORD[l] : "No result yet"}</em></li>
      ); })}</ol>
      <details class="ib-more"><summary>All checks in detail</summary><ul class="facts">{h.checks.map((c) => <li><span>{c.label}: {LEVEL_WORD[c.level]}</span><div>{c.reason}</div></li>)}</ul></details>

      <div class="tk-cols">
        <section><h2>Space used</h2>
          {bars ? <ul class="bars">{bars.map(([n, p, l]) => <li><span><b>{n}</b><span class="muted">{p}% {l}</span></span><i style={`--p:${Math.max(1, Math.min(100, p))}%`}></i></li>)}</ul> : <p class="muted">{usage || "No figures yet."}</p>}
        </section>
        <section><h2>Manage</h2>
          <p class="tk-btns"><a class="act-open" href="/desk/keys">API keys</a><a class="act-open" href="/desk/networks">Network names</a><a class="act-open" href="/desk/quality">Data check</a>
            <a class="act-open" href="/desk/rules">Rule changes{rules > 0 ? ` (${rules} to approve)` : ""}</a></p>
        </section>
      </div>
      <WavePanel progress={progress} fastLane={fastLane} asked={asked} back="/desk/system" />
    </Layout>
  );
};
