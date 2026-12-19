/**
 * Does a text name the token it was submitted for? On 17 December 2026 a full review of one token (and its question) was
 * stored under another token's SCCF id, and would have turned a Haram ruling into Halal. The engine now refuses a draft
 * or question that nowhere names its own token, so the AI Analyst corrects the id in the same run.
 */
export const GENERIC = new Set(["token", "tokens", "tokenized", "tokenised", "coin", "coins", "protocol", "finance", "network", "networks", "chain",
  "labs", "stock", "stocks", "bstocks", "ondo", "wrapped", "bridged", "staked", "digital", "crypto", "dollar", "dollars", "cash", "money", "gold",
  "silver", "game", "games", "gaming", "world", "global", "first", "open", "security", "technology", "foundation", "ecosystem", "formerly",
  "group", "project", "platform", "exchange", "bitcoin", "ethereum", "solana", "with", "from", "that", "this"]);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const has = (text: string, term: string, flags = "iu") => new RegExp(`(^|[^\\p{L}\\p{N}])${esc(term)}($|[^\\p{L}\\p{N}])`, flags).test(text);

export function namesToken(asset: { name: string; ticker: string }, texts: (string | null | undefined)[]): boolean {
  const text = texts.filter(Boolean).join(" \n ").replace(/₮/g, "T"); // Tether writes USA₮ and USD₮
  const name = (asset.name ?? "").trim();
  const ticker = (asset.ticker ?? "").trim();
  // A short ticker is often an ordinary word (ONE, SKY, H), so it counts only in its own capitals.
  if (ticker && has(text, ticker, ticker.length <= 4 ? "u" : "iu")) return true;
  const terms = [name, name.replace(/\(.*?\)/g, " ").replace(/\s+/g, " ").trim(),
    ...name.split(/[^\p{L}\p{N}.]+/u).filter((w) => w.length >= 4 && !GENERIC.has(w.toLowerCase()))];
  return terms.some((t) => !!t && has(text, t));
}

export const wrongToken = (assetId: string, a: { name: string; ticker: string }, what: string) =>
  `This ${what} was submitted for ${assetId}, which is ${a.name} (${a.ticker}), but nothing in it names that token. If it is about another token, send it with that token's assetId (GET /analyst/assets?q=). If it is the right token, name it in the text.`;
