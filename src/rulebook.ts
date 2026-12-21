/**
 * Plain-language reference for the SCCF Rulebook, shown on the Scholar's Desk (Rulebook tab, code tooltips).
 * The questions themselves come from the live check catalog; this file holds the names and explanations.
 * Keep it in step with the Decision Tables and the plain guide (claude.ai artifact "SCCF Shariah Methodology: A Plain Guide").
 */

export type StatusName = "Halal" | "Doubtful" | "Haram" | "Check the company";

export interface CodeInfo { code: string; status: StatusName; name: string; when: string }

/** The 14 result codes, with the plain names of the approved Decision Tables. There is no R6. */
export const CODES: CodeInfo[] = [
  { code: "H1", status: "Halal", name: "Compliant", when: "No concern found and no special condition. Chain coins, utility tokens, clean staking tokens." },
  { code: "H2", status: "Halal", name: "Compliant with conditions", when: "Allowed with a condition: spot exchange for stablecoins and gold, face value for debt tokens, or \"don't use the platform's haram products\"." },
  { code: "D1", status: "Doubtful", name: "Not enough Shariah information yet", when: "A fact needed for the ruling could not be found, or the token could not be identified. It can change once the facts emerge." },
  { code: "D2", status: "Doubtful", name: "Unresolved Shariah concern", when: "A real project with an open question: a token with no stated use, or a mutual insurance pool not yet reviewed." },
  { code: "D3", status: "Doubtful", name: "Discouraged: branding, perception or speculative use", when: "Meme-origin coins that are now real assets but whose branding and speculative use call for avoidance." },
  { code: "D4", status: "Doubtful", name: "Leans towards a haram business, below the limit", when: "Haram activity is significant but not dominant, such as a haram-focused platform with haram business under half." },
  { code: "D5", status: "Doubtful", name: "Proven fraud, manipulation or deception", when: "A current, unresolved finding by a regulator or court. Settled findings go to the trust rating. Fraud alone never makes a token Haram." },
  { code: "R1", status: "Haram", name: "Interest (riba)", when: "Interest paid or built in, loans with a fee, lent deposits, unallocated gold." },
  { code: "R2", status: "Haram", name: "Derivatives and leverage", when: "Perpetual futures, price-tracking contracts, synthetic indexes, futures-funding yield." },
  { code: "R3", status: "Haram", name: "Gambling, loot boxes, prediction and decision markets", when: "Games built on chance, random packs, decision-market tokens." },
  { code: "R4", status: "Haram", name: "Prohibited business, content or hype-token sales", when: "Prohibited services or content, music NFTs, launchpads for hype tokens, plainly prohibited companies." },
  { code: "R5", status: "Haram", name: "Too much haram income reaches the token", when: "Haram income paid to holders above one third, or a haram-focused platform's other haram business." },
  { code: "R7", status: "Haram", name: "Not an asset (not māl)", when: "Pure hype with no right or use, a token that only prevents harm, a wrapped copy whose backing is lost. Shown to users as \"Haram: not an asset\"." },
  { code: "S1", status: "Check the company", name: "Token structure acceptable; company not screened", when: "Tokenized shares only: the user should check the company with a Shariah stock-screening service." },
];

export const CODE_BY_ID: Record<string, CodeInfo> = Object.fromEntries(CODES.map((c) => [c.code, c]));

/** The catalog's sections in plain words. */
export const SECTIONS: Record<string, { name: string; what: string }> = {
  ZERO: { name: "Step 1: Is it an asset?", what: "Asked of every token before anything else. Something with no value, right or use is not property (māl)." },
  FIAT: { name: "Currency-backed stablecoins", what: "A token backed by cash or cash-like reserves, tracking a currency (USDC type)." },
  REWARD: { name: "Rewards on stablecoins", what: "Judged apart from the coin: a haram reward usually leaves the coin unaffected if it can be refused." },
  CRYPTO: { name: "Crypto-backed and algorithmic stablecoins", what: "A dollar token held stable by crypto collateral, hedges or an algorithm." },
  GOLD: { name: "Gold and silver tokens", what: "A token backed by physical metal: money by nature, so exchange follows sarf." },
  NATIVE: { name: "Chain coins", what: "The coin of a blockchain, used for fees and security (BTC, ETH)." },
  WRAP: { name: "Wrapped and bridged copies", what: "A copy of another token issued by someone else (WBTC type)." },
  LST: { name: "Staking tokens", what: "A token received for staking or depositing another coin." },
  EXCH: { name: "Platform and governance tokens", what: "The token of an exchange, lending app or other DeFi platform." },
  RWA: { name: "Real-world asset platforms", what: "The token of a platform that puts real-world assets on chain." },
  LAUNCH: { name: "Launchpads", what: "The token of a platform where new tokens are launched." },
  DM: { name: "Decision-market tokens", what: "A token traded in, or created through, prediction or decision markets." },
  UTIL: { name: "Utility tokens", what: "A token used to pay for a real service." },
  GAME: { name: "Game tokens", what: "The token of a game." },
  FAN: { name: "Fan tokens", what: "A sports club's or brand's fan token." },
  SOCIAL: { name: "Social and access tokens", what: "A token giving access to a community, creator or content." },
  NFT: { name: "NFTs", what: "A unique digital item." },
  DEBT: { name: "Debt tokens", what: "A token representing money owed: transferable only at face value." },
  INS: { name: "Insurance and cover tokens", what: "A token tied to insurance or risk cover." },
  INDEX: { name: "Index tokens", what: "A token holding a basket of other tokens: the strictest part decides." },
  AIR: { name: "Airdrops", what: "A free distribution of tokens: judged by what you must hold or do, and what you receive." },
  MEME: { name: "Meme tokens", what: "A token that began as a joke or hype." },
  ALL: { name: "Rules for every type", what: "Rules that apply across all tables." },
  STOCK: { name: "Tokenized shares", what: "A token linked to a company's shares, judged from its own legal documents." },
};

/** The Scholar's standing decisions, as in the AI Analyst's playbook. */
export const STANDING: { topic: string; decision: string }[] = [
  { topic: "Stablecoins as money", decision: "Each stablecoin is its own kind of money: exchange it on the spot, at any agreed rate. Issuer disclaimers (\"not a claim, deposit or debt obligation\") are legal wording, not a Shariah issue. Interest the issuer earns on its reserves does not taint the token." },
  { topic: "Stablecoin rewards", decision: "Interest-based rewards from the issuer, brand owner or a third party are not halal; the coin is unaffected if the reward can be separated. Interest every holder earns automatically and cannot separate makes the coin Haram (R1). Rewards not from interest are promotional gifts and halal." },
  { topic: "Gold and silver", decision: "Same kind as the metal: equal weight, on the spot. Unallocated metal is Haram, R1 (AAOIFI Standard No. 57; provisional); joint ownership of a named pool is fine. Lent metal, including gold leasing for a fee, is R1; a true ijarah lease is permissible." },
  { topic: "Tokenized shares (bStocks)", decision: "Decided 19 December 2026: that the programme borrows its backing shares does not by itself make ownership unconfirmed. When the prospectus confirms the shares are held for the holders, kept separate, and delivered or sold on exit, the result is \"Check the company\" (S1) unless another problem applies: a derivative or leveraged product is Haram (SOXLB, R2), and a prohibited business or proven fraud keeps its own result." },
  { topic: "Wrapped tokens", decision: "Take the original's ruling and code unless they add a feature such as yield (wrapped Bitcoin is H1)." },
  { topic: "Staking", decision: "If depositors' assets are lent at interest, the token is R1 whatever the share, even when the interest reaching holders is unconfirmed (autoETH, sfrxETH). Restaking pay from a haram service is haram." },
  { topic: "Fraud checks", decision: "Only a current finding by a regulator or court counts (unresolved, under appeal, or the conduct continuing). A settled finding, with its terms met, goes to the trust rating, not the ruling (4 December 2026)." },
  { topic: "Chain coins", decision: "BTC, ETH and similar coins are non-monetary digital assets, not money. A foundation's marketing of interest-based products does not by itself make a neutral chain's coin Doubtful unless the coin's value depends on them (15 and 24 November 2026)." },
];

/** The leading status word of an outcome text, for colouring ("Haram, R1" -> "Haram"). */
export function outcomeStatus(text: string | null | undefined): StatusName | null {
  const m = /^(Halal|Doubtful|Haram|Check the company)/.exec(text ?? "");
  return m ? (m[1] as StatusName) : null;
}
