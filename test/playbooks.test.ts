import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { app } from "../src/index";

// The nightly tasks read their instructions from the engine, so that the repository can be private.
describe("the playbooks", () => {
  for (const [door, lastHeading] of [["analyst", "## Pilot run"], ["checker", "## Final summary"]] as const)
    it(`/${door}/playbook gives the whole text, only with the key`, async () => {
      expect((await app.request(`/${door}/playbook`, {}, env)).status).toBe(401);
      const res = await app.request(`/${door}/playbook`, { headers: { Authorization: "Bearer test-analyst-key" } }, env);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain(lastHeading);
      expect(await env.DB.prepare("SELECT 1 FROM meta WHERE key = 'analyst_seen'").first()).toBeNull();
    });
});
