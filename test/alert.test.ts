import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { alertMessage, sendAlert, healthAndAlert } from "../src/alert";
import type { Health } from "../src/health";

const h = (level: Health["level"], checks: Health["checks"] = []): Health => ({ level, checkedAt: "2026-12-12T04:47:00.000Z", checks });
const RED = h("red", [
  { id: "analyst", label: "AI Analyst", level: "red", reason: "Has not checked in for 3 days." },
  { id: "backup", label: "Nightly backup", level: "amber", reason: "Backup is smaller than usual." },
  { id: "ranking", label: "Market ranking", level: "green", reason: "Updated 1 hour ago." },
]);

afterEach(() => vi.restoreAllMocks());

describe("which email the daily self-check sends", () => {
  it("red: names each red and amber check with its reason, the Dubai time and the desk link", () => {
    const m = alertMessage(h("green"), RED)!;
    expect(m.subject).toBe("Najm Screener: engine status red");
    expect(m.text).toContain("Sat 12 Dec, 08:47");
    expect(m.text).toContain("Red: AI Analyst. Has not checked in for 3 days.");
    expect(m.text).toContain("Amber: Nightly backup. Backup is smaller than usual.");
    expect(m.text).not.toContain("Market ranking");
    expect(m.text).toContain("https://sccf-engine.doctorfarrukhhabib.workers.dev/desk/system");
  });
  it("back to normal after a red day; nothing on an ordinary or amber day", () => {
    expect(alertMessage(RED, h("green"))!.subject).toBe("Najm Screener: engine status back to normal");
    expect(alertMessage(h("green"), h("green"))).toBeNull();
    expect(alertMessage(h("green"), h("amber"))).toBeNull();
    expect(alertMessage(null, h("green"))).toBeNull();
  });
});

describe("sending through Brevo", () => {
  it("posts to Brevo's email API with the key, the sender and Dr Farrukh's address", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ messageId: "x" }), { status: 201 }));
    const r = await sendAlert({ BREVO_API_KEY: "k-123", ALERT_FROM: "alerts@azkaadvisors.com" }, { subject: "S", text: "Line one\nLine two" });
    expect(r).toBe("sent");
    const [url, init] = spy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.brevo.com/v3/smtp/email");
    expect((init.headers as Record<string, string>)["api-key"]).toBe("k-123");
    const body = JSON.parse(String(init.body));
    expect(body.sender).toEqual({ email: "alerts@azkaadvisors.com", name: "Najm Screener" });
    expect(body.to).toEqual([{ email: "farrukh@azkaadvisors.com" }]);
    expect(body.subject).toBe("S");
    expect(body.textContent).toBe("Line one\nLine two");
    expect(body.htmlContent).toContain("Line one<br>Line two");
  });
  it("skips quietly when the key or sender is not set, and reports Brevo's refusal", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("bad sender", { status: 400 }));
    expect(await sendAlert({}, { subject: "S", text: "t" })).toMatch(/^skipped/);
    expect(spy).not.toHaveBeenCalled();
    expect(await sendAlert({ BREVO_API_KEY: "k", ALERT_FROM: "a@b.c" }, { subject: "S", text: "t" })).toMatch(/^failed: HTTP 400/);
  });
});

describe("the daily self-check sends its own alert", () => {
  it("emails once when the check is red and records the result with the check", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 201 }));
    const saved = await healthAndAlert({ ...env, BREVO_API_KEY: "k", ALERT_FROM: "a@b.c" } as any, async () => RED);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(saved.alert).toBe("sent");
    const row = await env.DB.prepare("SELECT report FROM job_runs WHERE job = 'health' ORDER BY id DESC LIMIT 1").first<{ report: string }>();
    expect(JSON.parse(row!.report).alert).toBe("sent");
  });
});
