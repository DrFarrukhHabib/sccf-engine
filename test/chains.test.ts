import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/index";
import { hashKey } from "../src/auth/keys";
import { chainIdFor, servedAddress, SWAP_CHAINS } from "../src/chains";

// Token identity, PR 1: network names become chainIds for the protocol's six swap chains only.
const db = env.DB;
const KEY = "sccf_chains_client_key_0000000000000000000000000";
const call = (path: string) => app.request(path, { headers: { "X-API-Key": KEY } }, env);
const get = async (path: string) => (await (await call(path)).json()) as any;
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const SOL = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

describe("chainIdFor", () => {
  it("maps each swap chain's names, whatever the case or spacing", () => {
    expect(chainIdFor("Ethereum")).toBe(1);
    expect(chainIdFor(" erc-20 ")).toBe(1);
    expect(chainIdFor("OP Mainnet")).toBe(10);
    expect(chainIdFor("BSC")).toBe(56);
    expect(chainIdFor("BNB Smart Chain")).toBe(56);
    expect(chainIdFor("Polygon  PoS")).toBe(137);
    expect(chainIdFor("Base")).toBe(8453);
    expect(chainIdFor("Arbitrum One")).toBe(42161);
  });

  it("never maps a look-alike chain or any other network", () => {
    for (const n of ["Arbitrum Nova", "Polygon zkEVM", "opBNB", "BNB Beacon Chain", "Optimism Sepolia", "Base Sepolia", "Solana", "Tron", "BNB", ""])
      expect(chainIdFor(n), n).toBeNull();
  });

  it("covers exactly the six swap chains", () => {
    expect(SWAP_CHAINS.map((c) => c.chainId).sort((a, b) => a - b)).toEqual([1, 10, 56, 137, 8453, 42161]);
  });
});

describe("servedAddress", () => {
  it("lowercases a hex address on a swap chain and keeps everything else exactly", () => {
    expect(servedAddress(1, USDC)).toBe(USDC.toLowerCase());
    expect(servedAddress(1, "native")).toBe("native");
    expect(servedAddress(null, SOL)).toBe(SOL);
    expect(servedAddress(null, USDC)).toBe(USDC);
  });
});

describe("the API", () => {
  beforeAll(async () => {
    await db.prepare("INSERT OR IGNORE INTO criteria_versions (version, approved_at) VALUES ('1.0', '2026-11-19')").run();
    await db.prepare("INSERT INTO api_clients (id, name, key_hash, preliminary, created_at) VALUES ('ch1', 'Chains', ?, 0, '2026-11-01')").bind(await hashKey(KEY)).run();
    await db.prepare("INSERT INTO assets (id, name, ticker, class) VALUES ('CH-1', 'Chain Coin', 'CHC', 'FIAT')").run();
    await db.prepare("INSERT INTO rulings (id, asset_id, criteria_version, status, code, created_at) VALUES ('CH1-a', 'CH-1', '1.0', 'Halal', 'H1', '2026-12-01T00:00:00Z')").run();
    await db.prepare("INSERT INTO signatures (ruling_id, role, by_whom, at) VALUES ('CH1-a', 'approved', 'Shariah Scholar', '2026-12-01T01:00:00Z')").run();
    for (const [network, address] of [["Ethereum", USDC], ["ERC-20", USDC], ["Arbitrum Nova", "0x00000000000000000000000000000000000000aa"], ["Solana", SOL], ["Base", "native"]])
      await db.prepare("INSERT INTO network_addresses (asset_id, ruling_id, network, address, source, checked_at) VALUES ('CH-1', 'CH1-a', ?, ?, 'analyst', '2026-12-01T00:00:00Z')").bind(network, address).run();
  });

  it("gives each address its chainId, lowercase on swap chains, unverified, once per chain", async () => {
    const nets = (await get("/v1/assets/CH-1")).ruling.networks;
    expect(nets).toHaveLength(4);
    // "Ethereum" and "ERC-20" name the same chain: the address is shown once.
    const eth = nets.filter((n: any) => n.chainId === 1);
    expect(eth).toHaveLength(1);
    expect(eth[0]).toMatchObject({ chainId: 1, address: USDC.toLowerCase(), verified: false });
    expect(nets).toContainEqual({ network: "Arbitrum Nova", chainId: null, address: "0x00000000000000000000000000000000000000aa", verified: false });
    expect(nets).toContainEqual({ network: "Solana", chainId: null, address: SOL, verified: false });
    expect(nets).toContainEqual({ network: "Base", chainId: 8453, address: "native", verified: false });
  });

  it("finds a token by chainId and address, in any letter case", async () => {
    const ids = async (q: string) => (await get(`/v1/lookup?${q}`)).rulings.map((r: any) => r.assetId);
    expect(await ids(`chainId=1&address=${USDC}`)).toEqual(["CH-1"]);
    expect(await ids(`chainId=1&address=${USDC.toLowerCase()}`)).toEqual(["CH-1"]);
    expect(await ids(`chainId=8453&address=${USDC}`)).toEqual([]);
    // Arbitrum Nova is not Arbitrum One.
    expect(await ids("chainId=42161&address=0x00000000000000000000000000000000000000aa")).toEqual([]);
  });

  it("refuses a chainId that is not a swap chain, or a chainId without an address", async () => {
    expect((await call(`/v1/lookup?chainId=42170&address=${USDC}`)).status).toBe(400);
    expect((await call(`/v1/lookup?chainId=abc&address=${USDC}`)).status).toBe(400);
    expect((await call("/v1/lookup?chainId=1")).status).toBe(400);
    expect((await call(`/v1/lookup?chainId=1&network=Ethereum&address=${USDC}`)).status).toBe(400);
  });

  it("still finds a token by network name and address", async () => {
    expect((await get(`/v1/lookup?network=erc-20&address=${USDC}`)).count).toBe(1);
  });
});
