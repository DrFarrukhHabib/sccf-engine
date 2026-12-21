import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import fixture from "./fixtures/catalog-v1.json";
import { importCatalog, loadCatalog, type Catalog, type Check } from "../src/catalog/load";

let catalog: Catalog;

const isDecision = (c: Check) => /^(Status|Route)/.test(c.type);
const isTerminal = (c: Check) =>
  c.question.startsWith("Otherwise") || c.type.startsWith("Route") || c.ifNotFound === null;

beforeAll(async () => {
  await importCatalog(env.DB, fixture as any);
  catalog = await loadCatalog(env.DB, "1.0");
});

describe("catalog v1.0", () => {
  it("loads version 1.0 with every live check", () => {
    expect(catalog.version).toBe("1.0");
    const all = Object.values(catalog.sections).flat();
    expect(all).toHaveLength(124);
    expect(all.map((c) => c.id)).toContain("NATIVE-R3");
  });

  it("ends every status section in an Otherwise or route row", () => {
    for (const [key, checks] of Object.entries(catalog.sections)) {
      const decisions = checks.filter(isDecision);
      if (decisions.length === 0) continue;
      expect(isTerminal(decisions[decisions.length - 1]), key).toBe(true);
    }
  });

  it("puts a fraud check before the first Halal outcome", () => {
    for (const [key, checks] of Object.entries(catalog.sections)) {
      const firstHalal = checks.findIndex((c) => c.ifYes?.startsWith("Halal"));
      if (firstHalal === -1) continue;
      const fraud = checks.findIndex((c) => c.ifYes === "Doubtful, D5");
      expect(fraud, key).toBeGreaterThanOrEqual(0);
      expect(fraud, key).toBeLessThan(firstHalal);
    }
  });

  it("does not load dropped or replaced checks", () => {
    const ids = Object.values(catalog.sections).flat().map((c) => c.id);
    for (const gone of ["STOCK-4B", "STOCK-4C", "STOCK-4D", "DEBT-2", "SHARE-1", "SHARE-2"]) {
      expect(ids).not.toContain(gone);
    }
  });

  it("uses S1 only in tokenized stocks", () => {
    const s1 = Object.entries(catalog.sections).flatMap(([key, checks]) =>
      checks.filter((c) => c.ifYes?.includes("(S1)")).map(() => key),
    );
    expect(s1.length).toBeGreaterThan(0);
    expect(new Set(s1)).toEqual(new Set(["STOCK"]));
  });

  it("keeps check order within a section", () => {
    expect(catalog.sections.EXCH.map((c) => c.id).slice(4, 6)).toEqual(["EXCH-OUT", "EXCH-5"]);
  });
});

import { catalogToSql } from "../src/catalog/sql";

describe("catalogToSql", () => {
  it("builds SQL that loads the same catalog, apostrophes included", async () => {
    const sql = catalogToSql({ ...(fixture as any), version: "sql-test" });
    expect(sql).toContain("issuer''s reserve interest");
    for (const stmt of sql.split(";\n").filter((s) => s.trim())) await env.DB.prepare(stmt).run();
    const loaded = await loadCatalog(env.DB, "sql-test");
    expect(loaded.sections).toEqual(catalog.sections);
  });
});

describe("H2 for a feature users must avoid (rule approved 21 December 2026)", () => {
  it("each of the eight tables gives H2 when such a feature exists; anything earlier still decides first; unanswered stays H1", async () => {
    const { loadCatalog, importCatalog } = await import("../src/catalog/load");
    const { deriveOutcome } = await import("../src/rules/derive");
    const { env } = await import("cloudflare:test");
    const fixture = (await import("./fixtures/catalog-v1.json")).default as any;
    await importCatalog(env.DB, fixture);
    const cat = await loadCatalog(env.DB, "1.0");
    for (const s of ["NATIVE", "LST", "RWA", "UTIL", "GAME", "FAN", "SOCIAL", "NFT"]) {
      const ids = cat.sections[s].map((c) => c.id);
      expect(ids.indexOf(`${s}-AVOID`), s).toBe(ids.findIndex((id) => cat.sections[s].find((c) => c.id === id)!.question.startsWith("Otherwise")) - 1);
      const no = Object.fromEntries(cat.sections[s].filter((c) => !c.question.startsWith("Otherwise")).map((c) => [c.id, "no" as const]));
      expect(deriveOutcome(cat, s, { ...no, [`${s}-AVOID`]: "yes" }), s).toMatchObject({ status: "Halal", code: "H2", decidingCheckId: `${s}-AVOID` });
      const { [`${s}-AVOID`]: _, ...rest } = no;
      expect(deriveOutcome(cat, s, rest).code, s).not.toBe("H2");
    }
    expect(deriveOutcome(cat, "UTIL", { "UTIL-1": "yes", "UTIL-AVOID": "yes" })).toMatchObject({ status: "Haram", code: "R4" });
  });
});
