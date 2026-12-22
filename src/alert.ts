import { latestHealth, runHealth, saveHealth, type Health } from "./health";
import { dubaiTime } from "./schedule";

/**
 * The engine emails Dr Farrukh itself when its daily self-check is red, and once more when it is back to normal,
 * through his Brevo account (free plan). Settings in Cloudflare: BREVO_API_KEY (secret) and ALERT_FROM (a sender
 * address already verified in Brevo); ALERT_TO is optional. Without them the engine skips the email and says so.
 */
export interface AlertEnv { BREVO_API_KEY?: string; ALERT_FROM?: string; ALERT_TO?: string }
export interface AlertMessage { subject: string; text: string }

export const ALERT_TO_DEFAULT = "farrukh@azkaadvisors.com";
const DESK = "https://sccf-engine.doctorfarrukhhabib.workers.dev/desk/system";
const BREVO_URL = "https://api.brevo.com/v3/smtp/email";

/** Red: one email naming the red and amber checks. Back from red: one all-clear. Otherwise nothing. */
export function alertMessage(previous: Health | null, current: Health): AlertMessage | null {
  const when = `${dubaiTime(current.checkedAt)} (Dubai time)`;
  if (current.level === "red") {
    const lines = [
      ...current.checks.filter((c) => c.level === "red").map((c) => `Red: ${c.label}. ${c.reason}`),
      ...current.checks.filter((c) => c.level === "amber").map((c) => `Amber: ${c.label}. ${c.reason}`),
    ];
    return { subject: "Najm Screener: engine status red",
      text: [`The engine's daily self-check is red. Checked ${when}.`, "", ...lines, "", `Details and a Check now button: ${DESK}`].join("\n") };
  }
  if (previous?.level === "red")
    return { subject: "Najm Screener: engine status back to normal",
      text: [`The engine's latest self-check is no longer red: it is ${current.level}. Checked ${when}.`, "", `Desk: ${DESK}`].join("\n") };
  return null;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Sends one email through Brevo. Returns "sent", "skipped: …" or "failed: …" (never the key). */
export async function sendAlert(env: AlertEnv, m: AlertMessage): Promise<string> {
  if (!env.BREVO_API_KEY || !env.ALERT_FROM) return "skipped: the Brevo key or sender address is not set";
  try {
    const res = await fetch(BREVO_URL, {
      method: "POST",
      headers: { "api-key": env.BREVO_API_KEY, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        sender: { email: env.ALERT_FROM, name: "Najm Screener" },
        to: [{ email: env.ALERT_TO || ALERT_TO_DEFAULT }],
        subject: m.subject,
        textContent: m.text,
        htmlContent: `<p>${escapeHtml(m.text).replace(/\n/g, "<br>")}</p>`,
      }),
    });
    if (res.ok) return "sent";
    return `failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`.trim();
  } catch (e) {
    return `failed: ${String((e as Error)?.message ?? e).slice(0, 200)}`;
  }
}

/** The scheduled self-check: run, email if needed, then save with the email's result. */
export async function healthAndAlert(env: Parameters<typeof runHealth>[0] & AlertEnv,
  run: () => Promise<Health> = () => runHealth(env)): Promise<Health & { alert?: string }> {
  const previous = await latestHealth(env.DB);
  const current: Health & { alert?: string } = await run();
  const message = alertMessage(previous, current);
  if (message) current.alert = await sendAlert(env, message);
  await saveHealth(env.DB, current);
  return current;
}
