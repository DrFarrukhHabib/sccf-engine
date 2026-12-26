import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/index";
import { hashKey } from "../src/auth/keys";
import { approveSuggested, decideCopy, linkOwnAsset, suggestion, validateCopy } from "../src/copies";

// Token identity, PR 2: whether a bridged or wrapped copy counts as its original asset. The Scholar decides each one.
const db = env.DB;
const KEY = "sccf_copies_client_key_00000000000000000000000000";
const auth = { Authorization: "Bearer test-analyst-key", "Content-Type": "application/json" };
const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: auth, body: JSON.stringify(body) }, env);
const analystGet = async (path: string) => (await (await app.request(path, { headers: auth }, env)).json()) as any;
const apiGet = async (path: string) => (await (await app.request(path, { headers: { "X-API-Key": KEY } }, env)).json()) as any;
const BY = "scholar@example.com";
const A1 = "0x1111111111111111111111111111111111111111";
const A2 = "0x2222222222222222222222222222222222222222";

const check = (over: Record<string, unknown> = {}) => ({
  originalAssetId: "CP-USDC", name: "Bridged USDC", ticker: "USDC.e", kind: "bridged",
  backingHeldBy: "bridge contract", backingName: "Arbitrum canonical bridge", backingVerifiable: "yes", addedFeature: "no",
  chainIds: [42161], addresses: [{ chainId: 42161, address: A1.toUpperCase().replace("0X", "0x") }],
  summary: "USDC locked in Arbitrum's canonical bridge on Ethereum, minted one-for-one on Arbitrum.",
  evidence: [
    { text: "Arbitrum docs list USDC.e as bridged through the canonical bridge.", sourceUrl: "https://docs.arbitrum.io/x", accessedAt: "2026-12-18" },
    { text: "The contract on Arbiscan.", sourceUrl: "https://arbiscan.io/token/x", accessedAt: "2026-12-18" },
  ],
  ...over,
});

async function asset(id: string, ticker: string, status: string | null) {
  await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES (?, ?, ?, 'FIAT')").bind(id, `${ticker} coin`, ticker).run();
  if (!status) return;
  await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES (?, ?, '1.0', ?, ?, '2026-12-01T00:00:00Z')")
    .bind(`${id}-r`, id, status, status === "Halal" ? "H1" : "D1").run();
  await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES (?, 'approved', 'Shariah Scholar', '2026-12-01T01:00:00Z')").bind(`${id}-r`).run();
}

beforeAll(async () => {
  // The Checker comes first: here it passes every draft and copy check as it arrives, except where a test says otherwise.
  await db.batch([
    db.prepare("CREATE TRIGGER test_checker_drafts AFTER INSERT ON rulings WHEN NEW.id NOT LIKE 'CKD-%' BEGIN INSERT INTO draft_checks VALUES (NEW.id, NEW.asset_id, 'passed', 'Sources support it.', '[]', '[]', '2026-12-20'); END"),
    db.prepare("CREATE TRIGGER test_checker_copies AFTER INSERT ON copy_checks WHEN NEW.id NOT LIKE 'CKD-%' BEGIN INSERT INTO copy_reviews VALUES (NEW.id, NEW.copy_id, 'passed', 'Sources support it.', '[]', '[]', '2026-12-20'); END"),
  ]);
  await db.prepare("INSERT OR IGNORE INTO criteria_versions (version, approved_at) VALUES ('1.0', '2026-11-19')").run();
  await db.prepare("INSERT INTO api_clients (id, name, key_hash, preliminary, created_at) VALUES ('cp1', 'Copies', ?, 0, '2026-11-01')").bind(await hashKey(KEY)).run();
  await asset("CP-USDC", "USDC", "Halal");
  await asset("CP-ETH", "ETH", "Halal");
  await asset("CP-LINK", "LINK", "Halal");
  await asset("CP-DOUBT", "DBT", "Doubtful");
  await asset("CP-NONE", "NONE", null);
});

describe("what the facts point to", () => {
  const facts = (held: string, verifiable: string, feature: string) => suggestion({ backing_held_by: held, backing_verifiable: verifiable, added_feature: feature } as any).outcome;
  it("same as the original only for a verifiable bridge or issuer with no added feature", () => {
    expect(facts("bridge contract", "yes", "no")).toBe("inherits");
    expect(facts("issuer", "yes", "no")).toBe("inherits");
  });
  it("its own ruling for an added feature or backing that cannot be verified", () => {
    expect(facts("bridge contract", "yes", "yes")).toBe("own_ruling");
    expect(facts("issuer", "no", "no")).toBe("own_ruling");
  });
  it("the Scholar's judgment for a custodian or anything not found", () => {
    expect(facts("custodian", "yes", "no")).toBe("judgment");
    expect(facts("bridge contract", "not_found", "no")).toBe("judgment");
    expect(facts("bridge contract", "yes", "not_found")).toBe("judgment");
  });
});

describe("checking a submission", () => {
  const err = (over: Record<string, unknown>) => ("error" in validateCopy(check(over) as any) ? (validateCopy(check(over) as any) as any).error : null);
  it("accepts a complete check and lowercases its addresses", () => {
    const v = validateCopy(check() as any);
    expect("value" in v && v.value.addresses[0].address).toBe(A1);
  });
  it("refuses chains outside the six, missing addresses, bad addresses and a single source", () => {
    expect(err({ chainIds: [42170] })).toMatch(/chainIds/);
    expect(err({ chainIds: [42161, 8453] })).toMatch(/chain 8453/);
    expect(err({ addresses: [{ chainId: 42161, address: "0x12" }] })).toMatch(/not a contract address/);
    expect(err({ addresses: [{ chainId: 1, address: A1 }] })).toMatch(/not in chainIds/);
    expect(err({ evidence: [check().evidence[0], check().evidence[0]] })).toMatch(/two different pages/);
    expect(err({ kind: "canonical" })).toMatch(/kind/);
    expect(err({ backingHeldBy: "exchange" })).toMatch(/backingHeldBy/);
  });
});

describe("the AI Analyst's calls and the Scholar's decisions", () => {
  let first: { copyId: string; checkId: string };

  it("refuses a copy of an asset with no approved ruling", async () => {
    const res = await post("/analyst/copies", check({ originalAssetId: "CP-NONE" }));
    expect(res.status).toBe(422);
  });

  it("records a first check as a new copy, and refuses the same copy twice", async () => {
    const res = await post("/analyst/copies", check());
    expect(res.status).toBe(201);
    first = (await res.json()) as any;
    expect(first.copyId).toBe("CP-USDC-C01");
    expect((await post("/analyst/copies", check())).status).toBe(409);
    expect((await post("/analyst/copies", check({ copyId: first.copyId }))).status).toBe(409); // still waiting
    expect(await analystGet("/analyst/copies?assetId=CP-USDC")).toEqual([{ copyId: "CP-USDC-C01", name: "Bridged USDC", ticker: "USDC.e", kind: "bridged", latest: "waiting" }]);
  });

  it("a waiting copy is not served to clients", async () => {
    expect((await apiGet("/v1/assets/CP-USDC")).ruling.copies).toEqual([]);
  });

  it("a return needs a note, puts the copy back on the AI Analyst's list, and takes a new check", async () => {
    await expect(decideCopy(db, first.checkId, "returned", { by: BY })).rejects.toThrow(/Say what/);
    await decideCopy(db, first.checkId, "returned", { note: "Name the bridge contract", by: BY });
    await expect(decideCopy(db, first.checkId, "inherits", { by: BY })).rejects.toThrow(/already been decided/);
    const q = await analystGet("/analyst/queue");
    expect(q.copies.returned.map((r: any) => r.copyId)).toEqual(["CP-USDC-C01"]);
    const res = await post("/analyst/copies", check({ copyId: first.copyId }));
    expect(res.status).toBe(200);
    first = (await res.json()) as any;
    expect((await analystGet("/analyst/queue")).copies.returned).toEqual([]);
  });

  it("approving all plainly matching copies leaves custodial and unclear ones for the Scholar", async () => {
    const peg = (await (await post("/analyst/copies", check({ originalAssetId: "CP-ETH", name: "Binance-Peg Ethereum", ticker: "ETH", chainIds: [56],
      addresses: [{ chainId: 56, address: A2 }], backingHeldBy: "custodian", backingName: "Binance" }))).json()) as any;
    expect(await approveSuggested(db, BY, "2026-12-05T00:00:00Z")).toBe(1);
    const waiting = (await db.prepare("SELECT k.copy_id FROM copy_checks k WHERE NOT EXISTS (SELECT 1 FROM copy_decisions d WHERE d.check_id = k.id)").all()).results;
    expect(waiting).toEqual([{ copy_id: peg.copyId }]);
  });

  it("serves the approved copy with the original's record, and in /v1/copies", async () => {
    const copies = (await apiGet("/v1/assets/CP-USDC")).ruling.copies;
    expect(copies).toEqual([{
      copyId: "CP-USDC-C01", name: "Bridged USDC", ticker: "USDC.e", kind: "bridged", backingHeldBy: "bridge contract (Arbitrum canonical bridge)",
      chainIds: [42161], referenceAddresses: [{ chainId: 42161, address: A1 }], inherits: true, ownAssetId: null, approvedAt: expect.any(String),
    }]);
    const all = await apiGet("/v1/copies");
    expect(all.copies.map((x: any) => `${x.originalAssetId}:${x.copyId}`)).toEqual(["CP-USDC:CP-USDC-C01"]);
  });

  it("finds the original asset by a copy's address and chainId", async () => {
    const found = await apiGet(`/v1/lookup?chainId=42161&address=${A1}`);
    expect(found.rulings.map((r: any) => r.assetId)).toEqual(["CP-USDC"]);
    expect((await apiGet(`/v1/lookup?chainId=1&address=${A1}`)).count).toBe(0);
  });

  it("reports the new copy list in /v1/changes", async () => {
    const res = await apiGet("/v1/changes?since=2026-12-02");
    const change = res.changes.find((x: any) => x.assetId === "CP-USDC");
    expect(change.change).toBe("copies");
    expect(change.ruling.copies).toHaveLength(1);
  });

  it("a copy that needs its own ruling becomes a token request, unless its own SCCF id is given", async () => {
    const peg = (await db.prepare("SELECT k.id FROM copy_checks k JOIN copies c ON c.id = k.copy_id WHERE c.original_asset_id = 'CP-ETH'").first<{ id: string }>())!;
    await decideCopy(db, peg.id, "own_ruling", { note: "Custodial", by: BY });
    const req = await db.prepare("SELECT text FROM requests WHERE type = 'scholar-token' AND text LIKE 'Binance-Peg Ethereum%'").first<{ text: string }>();
    expect(req?.text).toMatch(/copy of ETH coin \(CP-ETH\), through WRAP/);
    const served = (await apiGet("/v1/assets/CP-ETH")).ruling.copies;
    expect(served[0]).toMatchObject({ ticker: "ETH", inherits: false, ownAssetId: null });
  });

  it("refuses an own SCCF id that is the original or unknown", async () => {
    const c = (await (await post("/analyst/copies", check({ originalAssetId: "CP-ETH", name: "Wrapped Ether", ticker: "WETH", kind: "wrapped_native", chainIds: [1],
      addresses: [{ chainId: 1, address: A2 }], backingHeldBy: "issuer", backingName: "WETH9 contract" }))).json()) as any;
    await expect(decideCopy(db, c.checkId, "own_ruling", { ownAssetId: "CP-ETH", by: BY })).rejects.toThrow(/different token/);
    await expect(decideCopy(db, c.checkId, "own_ruling", { ownAssetId: "CP-XX", by: BY })).rejects.toThrow(/No token/);
    await decideCopy(db, c.checkId, "own_ruling", { ownAssetId: "CP-LINK", by: BY });
    expect((await apiGet("/v1/assets/CP-ETH")).ruling.copies.find((x: any) => x.ticker === "WETH").ownAssetId).toBe("CP-LINK");
  });
});

describe("a copy that gets its own SCCF id", () => {
  const copyOf = async () => (await apiGet("/v1/assets/CP-ETH")).ruling.copies.find((x: any) => x.name === "Binance-Peg Ethereum");
  it("the request names the contract addresses to review", async () => {
    const req = await db.prepare("SELECT text FROM requests WHERE text LIKE 'Binance-Peg Ethereum%'").first<{ text: string }>();
    expect(req?.text).toContain(`BNB Chain ${A2}`);
  });
  it("is linked only by the same address on the same chain, of the same original", async () => {
    await asset("CP-BETH", "BETH", "Doubtful");
    expect(await linkOwnAsset(db, "CP-BETH", "CP-ETH", [{ network: "Ethereum", address: A2 }])).toEqual([]); // another chain
    expect(await linkOwnAsset(db, "CP-BETH", "CP-ETH", [{ network: "BNB Chain", address: A1 }])).toEqual([]); // another contract
    expect(await linkOwnAsset(db, "CP-BETH", "CP-USDC", [{ network: "BNB Chain", address: A2 }])).toEqual([]); // another original
    expect((await copyOf()).ownAssetId).toBeNull();
  });
  it("then serves the new id and reports the original's copy list as changed", async () => {
    expect(await linkOwnAsset(db, "CP-BETH", "CP-ETH", [{ network: "BEP-20", address: A2.toUpperCase().replace("0X", "0x") }], "2026-12-09T00:00:00.000Z")).toHaveLength(1);
    expect(await copyOf()).toMatchObject({ inherits: false, ownAssetId: "CP-BETH" });
    const change = (await apiGet("/v1/changes?since=2026-12-08T00:00:00Z")).changes.find((x: any) => x.assetId === "CP-ETH");
    expect(change.ruling.copies.find((x: any) => x.name === "Binance-Peg Ethereum").ownAssetId).toBe("CP-BETH");
    expect(await linkOwnAsset(db, "CP-LINK", "CP-ETH", [{ network: "BNB Chain", address: A2 }])).toEqual([]); // already linked
  });
  it("an approved copy never carries an own id", async () => {
    expect((await apiGet("/v1/assets/CP-USDC")).ruling.copies[0]).toMatchObject({ inherits: true, ownAssetId: null });
  });
});

describe("the copy survey list", () => {
  it("offers Halal assets only, routing tokens first, until surveyed", async () => {
    const ids = async () => (await analystGet("/analyst/queue")).copies.survey.map((s: any) => s.assetId).filter((id: string) => id.startsWith("CP-"));
    expect(await ids()).toEqual(["CP-ETH", "CP-USDC", "CP-LINK"]);
    expect((await post("/analyst/copies/surveys", { assetId: "CP-ETH", found: 2 })).status).toBe(201);
    expect((await post("/analyst/copies/surveys", { assetId: "CP-ETH", found: -1 })).status).toBe(422);
    expect(await ids()).toEqual(["CP-USDC", "CP-LINK"]);
  });

  it("pauses while more than 10 copy checks wait for the Checker, and opens again by itself", async () => {
    const { listsCheck } = await import("../src/health");
    const queue = async () => (await analystGet("/analyst/queue")).copies;
    const waiting = async (n: number) => {
      const id = `CKD-P${n}`;
      await db.prepare("INSERT INTO copies (id, original_asset_id, name, ticker, kind, created_at) VALUES (?, 'CP-LINK', ?, 'PLINK', 'bridged', '2099-01-01T00:00:00Z')").bind(id, id).run();
      await db.prepare(`INSERT INTO copy_checks (id, copy_id, chain_ids, addresses, backing_held_by, backing_name, backing_verifiable, added_feature, summary, evidence, created_at)
        VALUES (?, ?, '[1]', '[]', 'issuer', 'x', 'yes', 'no', 'x', '[]', '2099-01-01T00:00:00Z')`).bind(id, id).run();
    };
    for (let n = 1; n <= 10; n++) await waiting(n);
    expect(await queue()).toMatchObject({ surveyPaused: false, unchecked: 10 });
    expect((await queue()).survey.length).toBeGreaterThan(0);
    await waiting(11);
    const paused = await queue();
    expect(paused).toMatchObject({ surveyPaused: true, survey: [], unchecked: 11 });
    expect(paused.priority.length).toBeGreaterThan(0); // what the Scholar asked for first is never held back
    const line = await listsCheck(db, new Date("2099-01-01T01:00:00Z"));
    expect(line.reason).toContain("paused while the Checker has 11 copies to test");
    // The Checker works one off, 9 days later: the list opens again, and the pause itself is not counted as a delay.
    await db.prepare("INSERT INTO copy_reviews VALUES ('CKD-P1', 'CKD-P1', 'passed', 'ok', '[]', '[]', '2099-01-10T00:00:00Z')").run();
    expect((await queue()).surveyPaused).toBe(false);
    const after = await listsCheck(db, new Date("2099-01-10T01:00:00Z"));
    expect(after.reason).not.toMatch(/no progress[^.]*have not been looked for|paused/);
    // A stall after that is still reported.
    expect((await listsCheck(db, new Date("2099-01-13T01:00:00Z"))).reason).toMatch(/no progress[^.]*have not been looked for/);
    for (let n = 2; n <= 11; n++) await db.prepare("INSERT INTO copy_reviews VALUES (?1, ?1, 'passed', 'ok', '[]', '[]', '2099-01-10T00:00:00Z')").bind(`CKD-P${n}`).run();
  });
});

describe("native coins and the priority list", () => {
  const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
  const nativeEth = (over: Record<string, unknown> = {}) => check({ originalAssetId: "CP-ETH", name: "Ether on Arbitrum", ticker: "ETH", kind: "native",
    chainIds: [42161], addresses: [{ chainId: 42161, address: NATIVE }], backingHeldBy: "bridge contract", backingName: "Arbitrum rollup bridge", ...over });

  it("a native copy must use the native placeholder, and only a native copy may", () => {
    const err = (b: any) => (validateCopy(b) as any).error as string | undefined;
    expect(err(nativeEth({ addresses: [{ chainId: 42161, address: A1 }] }))).toMatch(/native coin's address/);
    expect(err(check({ addresses: [{ chainId: 42161, address: NATIVE }] }))).toMatch(/only for kind native/);
    expect(err(nativeEth())).toBeUndefined();
  });

  it("lists the Scholar's priority copies in his order, dropping each once submitted", async () => {
    const labels = async () => (await analystGet("/analyst/queue")).copies.priority.map((p: any) => p.copyTicker + "@" + p.originalTicker + ":" + p.chainIds.join(","));
    // Already submitted above: WETH (ETH, chain 1), USDC.e (USDC, Arbitrum), Binance-Peg ETH (ETH, BNB Chain).
    const before = await labels();
    expect(before.slice(0, 2)).toEqual(["WETH@ETH:137", "WBNB@BNB:56"]); // WETH on Polygon is a separate, bridged copy
    expect(before).not.toContain("WETH@ETH:1,10,8453,42161");
    expect(before).not.toContain("ETH@ETH:56");
    expect(before).toContain("ETH@ETH:10,8453,42161");
    const res = await post("/analyst/copies", nativeEth());
    expect(res.status).toBe(201);
    expect(await labels()).not.toContain("ETH@ETH:10,8453,42161");
  });

  it("serves a native copy with kind native once decided", async () => {
    const k = (await db.prepare("SELECT k.id FROM copy_checks k JOIN copies c ON c.id = k.copy_id WHERE c.is_native = 1").first<{ id: string }>())!;
    await decideCopy(db, k.id, "inherits", { by: BY });
    const served = (await apiGet("/v1/assets/CP-ETH")).ruling.copies.find((x: any) => x.kind === "native");
    expect(served).toMatchObject({ ticker: "ETH", inherits: true, referenceAddresses: [{ chainId: 42161, address: NATIVE }] });
    expect((await db.prepare("SELECT kind FROM copies WHERE is_native = 1").first<{ kind: string }>())?.kind).toBe("bridged");
  });
});

// The night of 26 December 2026: LINK on Polygon was refused because LINK on BNB Chain had the same ticker.
describe("several versions of a token under one ticker", () => {
  const BNB = "0xf8a0bf9cf54bb92f17374d9e9a321e6a111a51bd", POLYGON = "0x53e0bca35ec356bd5dddfebbd1fc0fd03fabad39", WBTC_OFT = "0x0555e30da8f98308edb960aa94c0db47230d2b9c";
  const link = (chainId: number, address: string, over: Record<string, unknown> = {}) => check({ originalAssetId: "CP-LINK", name: "Bridged LINK", ticker: "LINK", chainIds: [chainId], addresses: [{ chainId, address }], ...over });
  const waiting = async () => (await analystGet("/analyst/queue")).copies.priority.map((p: any) => p.label.slice(0, 12)) as string[];

  it("a second version is recorded beside the first when the AI Analyst says it is one", async () => {
    const first = await post("/analyst/copies", link(56, BNB));
    expect(first.status).toBe(201);
    expect(await waiting()).toEqual(expect.arrayContaining(["LINK on Poly"]));
    expect(await waiting()).not.toContain("LINK on BNB ");
    const refused = await post("/analyst/copies", link(137, POLYGON));
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as any).error).toContain("separateCopy: true");
    const second = await post("/analyst/copies", link(137, POLYGON, { separateCopy: true }));
    expect(second.status).toBe(201);
    expect(((await second.json()) as any).copyId).not.toBe(((await first.json()) as any).copyId);
    expect(await waiting()).not.toContain("LINK on Poly");
  });

  it("the same contract is never recorded twice, under any name", async () => {
    for (const over of [{ separateCopy: true }, { ticker: "LINK.e" }]) {
      const res = await post("/analyst/copies", link(56, BNB.toUpperCase().replace("0X", "0x"), over));
      expect(res.status).toBe(409);
      expect(((await res.json()) as any).error).toMatch(/^Already recorded as CP-LINK-C/);
    }
  });

  it("a priority entry with a contract is done once that contract is recorded, whatever name it was given", async () => {
    await asset("CP-WBTC", "WBTC", "Halal");
    expect(await waiting()).toContain("WBTC on BNB ");
    expect((await post("/analyst/copies", check({ originalAssetId: "CP-WBTC", name: "WBTC (LayerZero)", ticker: "wBTC.OFT", chainIds: [8453, 56],
      addresses: [{ chainId: 8453, address: WBTC_OFT }, { chainId: 56, address: WBTC_OFT }] }))).status).toBe(201);
    expect(await waiting()).not.toContain("WBTC on BNB ");
  });
});

describe("records are append-only", () => {
  it("refuses to change or delete copies, checks, decisions and surveys", async () => {
    for (const sql of ["UPDATE copies SET name = 'x'", "DELETE FROM copy_checks", "UPDATE copy_decisions SET decision = 'inherits'", "DELETE FROM copy_surveys", "DELETE FROM copy_own_assets"])
      await expect(db.prepare(sql).run()).rejects.toThrow(/append-only/);
  });
});
