/**
 * Correcting a token's identifying details (18 December 2026). A token is identified by its SCCF id; its name, ticker,
 * CoinGecko id and CoinMarketCap id are how clients match it. When one of these goes stale (a rename, a contract
 * migration), the Scholar corrects it with a note. Every change is kept, and clients are told through /v1/changes.
 */
import { Refused } from "./review/approve";

export const DETAIL_FIELDS = { name: "Name", ticker: "Ticker", coingecko_id: "CoinGecko id", cmc_id: "CoinMarketCap id" } as const;
type Field = keyof typeof DETAIL_FIELDS;

export interface DetailForm { name?: string; ticker?: string; coingeckoId?: string; cmcId?: string; note?: string }

/** Applies the changed fields only. An empty CoinGecko or CoinMarketCap id clears it (none exists). */
export async function correctDetails(db: D1Database, assetId: string, f: DetailForm, by: string, now = new Date().toISOString()): Promise<number> {
  const a = await db.prepare("SELECT id, name, ticker, coingecko_id, cmc_id FROM assets WHERE id = ?").bind(assetId)
    .first<{ id: string; name: string; ticker: string; coingecko_id: string | null; cmc_id: string | null }>();
  if (!a) throw new Refused(`No token ${assetId}`);
  const note = f.note?.trim();
  if (!note) throw new Refused("Give a note: what was wrong and where the right value comes from");
  const want: Record<Field, string | null> = {
    name: f.name?.trim() ?? a.name,
    ticker: f.ticker?.trim() ?? a.ticker,
    coingecko_id: f.coingeckoId === undefined ? a.coingecko_id : f.coingeckoId.trim() || null,
    cmc_id: f.cmcId === undefined ? a.cmc_id : f.cmcId.trim() || null,
  };
  if (!want.name || want.name.length > 100) throw new Refused("The name is required (at most 100 characters)");
  if (!want.ticker || want.ticker.length > 20 || /\s/.test(want.ticker)) throw new Refused("The ticker is required, without spaces (at most 20 characters)");
  if (want.coingecko_id && !/^[a-z0-9-]{1,100}$/.test(want.coingecko_id)) throw new Refused("A CoinGecko id is lowercase letters, digits and hyphens (for example telcoin-2)");
  if (want.cmc_id && !/^\d{1,10}$/.test(want.cmc_id)) throw new Refused("A CoinMarketCap id is a number");
  const changed = (Object.keys(DETAIL_FIELDS) as Field[]).filter((k) => (want[k] ?? null) !== (a[k] ?? null));
  if (changed.length === 0) throw new Refused("Nothing changed");
  // An id names one token only: a clash would make two tokens look like the same one.
  for (const k of ["coingecko_id", "cmc_id"] as const) {
    if (!changed.includes(k) || !want[k]) continue;
    const other = await db.prepare(`SELECT id, name FROM assets WHERE ${k} = ? AND id != ?`).bind(want[k], assetId).first<{ id: string; name: string }>();
    if (other) throw new Refused(`${DETAIL_FIELDS[k]} ${want[k]} already belongs to ${other.name} (${other.id})`);
  }
  await db.batch([
    db.prepare("UPDATE assets SET name = ?, ticker = ?, coingecko_id = ?, cmc_id = ? WHERE id = ?").bind(want.name, want.ticker, want.coingecko_id, want.cmc_id, assetId),
    ...changed.map((k) => db.prepare("INSERT INTO asset_detail_changes (asset_id, field, old_value, new_value, note, by_whom, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(assetId, k, a[k] ?? null, want[k] ?? null, note, by, now)),
  ]);
  return changed.length;
}

export async function detailHistory(db: D1Database, assetId: string) {
  return (await db.prepare("SELECT field, old_value, new_value, note, at FROM asset_detail_changes WHERE asset_id = ? ORDER BY id DESC")
    .bind(assetId).all<{ field: Field; old_value: string | null; new_value: string | null; note: string; at: string }>()).results;
}
