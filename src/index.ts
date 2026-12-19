import { Hono } from "hono";
import { analyst } from "./routes/analyst";
import { checker } from "./routes/checker";
import { createDesk } from "./routes/desk";
import { api } from "./routes/api";
import { runDaily } from "./jobs/daily";
import { publicStatus, recentHealth } from "./health";
import { runQuality } from "./quality";
import { healthAndAlert } from "./alert";

export type Bindings = {
  DB: D1Database;
  ANALYST_KEY: string;
  CMC_API_KEY?: string;
  /** Cloudflare Access: team domain (x.cloudflareaccess.com), application audience tag, and the Scholar's email. */
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  DESK_EMAIL?: string;
  /** R2 bucket for daily backups; until it exists the job reports that no backup was made. */
  BACKUPS?: R2Bucket;
  /** Service-account JSON and sheet for the Asset Register sync, until Najm reads the API. */
  GOOGLE_SA_JSON?: string;
  REGISTER_SHEET_ID?: string;
  REGISTER_TAB?: string;
  /** Secrets for the database-usage check (src/usage.ts): the Cloudflare account ID and an Account Analytics Read token. */
  CF_ACCOUNT_ID?: string;
  CF_ANALYTICS_TOKEN?: string;
  /** Alert email through Brevo (src/alert.ts): API key (secret), a sender verified in Brevo, optional recipient. */
  BREVO_API_KEY?: string;
  ALERT_FROM?: string;
  ALERT_TO?: string;
};
/** Cron schedules (UTC), as in wrangler.toml: the nightly job at 07:17 Dubai, the self-check at 08:47 Dubai. */
export const DAILY_CRON = "17 3 * * *";
/** The data check of every published ruling, at 08:02 Dubai, on its own so that it can never stop the other two. */
export const QUALITY_CRON = "2 4 * * *";
export const HEALTH_CRON = "47 4 * * *";
export const app = new Hono<{ Bindings: Bindings }>();
app.get("/health", (c) => c.json({ ok: true }));
// The engine's daily self-check, levels only (the desk shows the reasons).
app.get("/health/status", async (c) => {
  c.header("Cache-Control", "no-store");
  return c.json(publicStatus(await recentHealth(c.env.DB)));
});
app.route("/analyst", analyst);
app.route("/checker", checker);
app.route("/desk", createDesk());
app.route("/v1", api);
export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    if (event.cron === HEALTH_CRON) {
      ctx.waitUntil(healthAndAlert(env).then((h) => console.log(JSON.stringify({ job: "health", level: h.level, alert: h.alert ?? "none" }))));
      return;
    }
    if (event.cron === QUALITY_CRON) {
      ctx.waitUntil(runQuality(env.DB).then((q) => console.log(JSON.stringify({ job: "quality", rulings: q.rulings, findings: q.findings.length }))));
      return;
    }
    ctx.waitUntil(runDaily(env).then((r) => console.log(JSON.stringify({ job: "daily", ...r }))));
  },
} satisfies ExportedHandler<Bindings>;
