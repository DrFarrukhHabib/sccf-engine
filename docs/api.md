# Najm Screener API v1 — Developer Guide

Najm Screener publishes Shariah rulings on crypto tokens. Each ruling is researched by the AI Analyst and approved by a Shariah Scholar under the SCCF methodology. This guide is everything a developer needs to connect an app to the Najm Screener API (the Screener API for short).

- **Base URL:** `https://sccf-engine.doctorfarrukhhabib.workers.dev/v1`
- **Format:** JSON (UTF-8), plus one CSV export. All times are UTC.
- **Attribution:** every response carries `"poweredBy": "Najm Screener"`. Your app must show "Powered by Najm Screener" wherever it shows a ruling.

## 1. Access

Each client gets its own API key from the Scholar's Desk. Send it on every request:

```
X-API-Key: sccf_…
```

- **Keep the key on your server.** Never put it in a mobile app, a web page or a public repository. Fetch rulings server-side, store them, and serve your users from your copy.
- A key is either **standard** (approved rulings only) or **preliminary** (also sees AI drafts not yet approved, always marked as such). Most clients need standard.
- Keys can be revoked from the desk at any time; a revoked key gets `401`.

## 2. The ruling record (version 1)

Every endpoint returns rulings in this one shape, the same for every client. Show the texts as given: you may choose which fields to display, but do not reword them, because they are the Scholar's approved opinion.

```json
{
  "recordVersion": "1",
  "rulingId": "3f0c9a6e-…",
  "assetId": "SCCF-0104",
  "name": "USD Coin",
  "ticker": "USDC",
  "coingeckoId": "usd-coin",
  "networks": [{ "network": "Ethereum", "chainId": 1, "address": "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", "verified": false }],
  "class": "FIAT",
  "status": "Halal",
  "usageLine": "You may hold, buy, sell and use this token. Use it only in permissible activities.",
  "summary": {
    "whatItIs": "a dollar stablecoin backed by cash and short-term reserves",
    "why": "It is a payment token whose holders receive no interest.",
    "howToUse": "Exchange it only on the spot, at any agreed rate.",
    "thingsToKnow": "Rewards offered by some platforms for holding it are not halal."
  },
  "tiles": [
    { "title": "Is it an asset?", "result": "Pass", "line": "Yes. It has value and can be owned and transferred." },
    { "title": "What it is", "result": "Pass", "line": "What it is: a dollar stablecoin backed by cash and short-term reserves." },
    { "title": "Core Shariah test", "result": "Pass", "line": "…" },
    { "title": "Rewards and use", "result": "Concern", "line": "…" }
  ],
  "activity": { "hold": "Yes", "buySell": "Yes", "payments": "Yes", "rewards": "…", "lend": "No", "liquidity": "…" },
  "approvedAt": "2026-11-13",
  "lastReviewed": "2026-11-13",
  "nextReview": "2027-05-13",
  "updatedAt": "2026-11-13T09:46:20.120Z",
  "preliminary": false,
  "footer": "Approved by a Shariah Scholar on 13 November 2026. Last reviewed 13 November 2026. This is a Shariah opinion, not investment advice. Powered by Najm Screener.",
  "criteria": "SCCF 1.0"
}
```

| Field | Meaning |
| --- | --- |
| `recordVersion` | `"1"`. Changes only with a new API version. |
| `rulingId` | The ruling's permanent id. A new review gives a new id. |
| `assetId` | The engine's id for the token (`SCCF-####`). Stable; use it as your key. |
| `name`, `ticker` | Display name and ticker. Tickers are not unique across all tokens. |
| `coingeckoId` | CoinGecko id, when known. |
| `networks` | Chains and contract addresses given with this ruling (`address` is `native` for a chain's own coin). May be empty for older records. `chainId` is the EIP-155 chain id for the six swap chains (1 Ethereum, 10 Optimism, 56 BNB Chain, 137 Polygon PoS, 8453 Base, 42161 Arbitrum One) and `null` for every other network; on those six chains a contract address is given in lowercase. `verified` is `false`: these addresses were found during research and are not checked on-chain by the Screener. Use them only as a cross-check; never use them alone to decide whether a swap is allowed. |
| `inheritsFrom` | Present on a wrapped or bridged token that has its own record but follows its original's current ruling (for example WBTC follows Bitcoin): the original's `assetId`. Without an added feature it shows the original's status; with one, the stricter of its own and the original's. When its own approved text no longer fits, the original's texts are shown, except `whatItIs`, which stays the copy's own. If the original has no published ruling, such a copy has none either (`404`, "Not yet rated"). |
| `copies` | Bridged and wrapped copies of this asset that a Shariah Scholar has decided on (see below). Empty when none. |
| `company` | Only for `Check the company` (tokenized shares): `{name, stockTicker, exchange}` of the company behind the token, so the user can check it on a Shariah stock-screening service. `null` otherwise (and on older records until they are completed). |
| `metal` | `gold` or `silver` for a token backed by that metal, or a wrapped copy of one; `null` otherwise (and on older records until they are completed). Two tokens of the same metal are exchanged only in equal weight: see "If your app swaps or routes tokens". |
| `class` | The SCCF category that ruled it (e.g. `FIAT` stablecoin, `NATIVE` chain coin, `EXCH` exchange or governance token, `UTIL` utility, `MEME`). |
| `status` | One of `Halal`, `Doubtful`, `Haram`, `Haram: not an asset`, `Check the company` (tokenized shares: screen the company). |
| `usageLine` | One-line instruction for the user. Show it with the status. |
| `summary` | The plain-language explanation: `whatItIs`, `why`, `howToUse` (always present on new records), `thingsToKnow` (may be null). Older records imported from the earlier system may have nulls. |
| `tiles` | The four-step reasoning card. `result` is `Pass`, `Concern`, `Fail`, `Not assessed` or `Not applicable`. |
| `activity` | What the user may do: `hold`, `buySell`, `payments`, `rewards`, `lend`, `liquidity`. Values are short phrases such as `Yes`, `No`, `Avoid`, `Incidental only`, or a condition. |
| `approvedAt` | Date of the Scholar's approval; `null` while preliminary. |
| `lastReviewed` | Date the research was done. |
| `nextReview` | Scheduled re-review date (six months after approval). |
| `updatedAt` | Moment this record took effect: its approval, or, after a later ruling was withdrawn, the moment it came back into force (draft time if preliminary). |
| `preliminary` | `true` only for unapproved drafts (preliminary keys only). Such records also carry `disclaimer`, which you must show. |
| `lastApproved` | On a preliminary record: the status and date of the ruling still in force. |
| `footer` | Required wording; show it under the ruling. |
| `criteria` | Methodology version. |

### Copies

A bridged or wrapped copy of an asset (for example USDC.e on Arbitrum, WETH, or a Binance-Peg token) counts as that asset only when a Shariah Scholar has decided that its backing is held by a bridge contract or the issuer, can be verified, and the copy adds no feature such as yield. Each entry in `copies`:

```json
{ "copyId": "SCCF-0104-C01", "name": "Bridged USDC", "ticker": "USDC.e", "kind": "bridged",
  "backingHeldBy": "bridge contract (Arbitrum canonical bridge)", "chainIds": [42161],
  "referenceAddresses": [{ "chainId": 42161, "address": "0x…" }],
  "inherits": true, "ownAssetId": null, "approvedAt": "2026-12-22" }
```

| Field | Meaning |
| --- | --- |
| `copyId` | The copy's permanent id. |
| `kind` | `bridged`, `wrapped`, `wrapped_native`, or `native`: a chain's own coin that is another chain's asset (ETH on Arbitrum, Optimism and Base, bridged through each rollup's bridge; its reference address is `0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee`). |
| `backingHeldBy` | Who holds what backs the copy: a bridge contract, the issuer, or a custodian, with its name. |
| `chainIds` | The swap chains where the copy exists. |
| `referenceAddresses` | Contract addresses found in research, **not checked on-chain** by the Screener. Use them only as a cross-check. |
| `inherits` | `true`: the copy takes this asset's ruling. `false`: it does not; it needs its own ruling (`ownAssetId`, filled in automatically once the copy is reviewed as its own token, and reported as a `copies` change) and must never be treated as this asset. The token named by `ownAssetId` lists the same contract address in its own `networks`: that is one token, not a conflict. Until that token has a published ruling, the copy has no status of its own. |
| `approvedAt` | Date of the Scholar's decision. |

A copy that is not listed has not been decided: do not treat it as this asset.

The record never contains internal codes, rule numbers, research notes, trust ratings or market data.

## 3. Endpoints

All are `GET`. Errors return `{ "error": "…", "poweredBy": "Najm Screener" }`.

### `/rulings`
All current rulings. Optional filters: `status` (one of the status values above, with `Haram` also matching `Haram: not an asset`) and `class` (in capitals or not).
```
GET /v1/rulings?status=Halal
→ { "poweredBy": "Najm Screener", "count": 212, "rulings": [ …records… ] }
```

### `/assets/{assetId}`
One token's current ruling. `404` if it has none published; `known` in the answer is `true` when the token is registered but not yet rated, `false` when the `assetId` does not exist.
```
GET /v1/assets/SCCF-0104
→ { "poweredBy": "Najm Screener", "ruling": { …record… } }
```

### `/assets/{assetId}/on/{YYYY-MM-DD}`
The ruling that was in force at the end of a day, UTC (approved rulings only). For audits and disputes. A future date is refused with `400`.

### `/lookup`
Find a token the way your app knows it. Give exactly one of (two at once are refused with `400`):
- `coingeckoId=usd-coin`
- `cmcId=3408` (CoinMarketCap id)
- `ticker=USDC` (may return several tokens)
- `network=Ethereum&address=0xA0b8…` (both required; not case-sensitive)
- `chainId=1&address=0xA0b8…` (both required; `chainId` must be one of the six swap chains above; the address is not case-sensitive). This also finds an asset through a copy's `referenceAddresses`; check the record's `copies` to see whether that copy inherits.
```
GET /v1/lookup?network=Ethereum&address=0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48
→ { "poweredBy": "Najm Screener", "count": 1, "rulings": [ …record… ] }
```
`count: 0` means there is no published ruling for that token yet. For `coingeckoId`, `cmcId` and `ticker` the answer also carries `known`: with `count: 0`, `true` means that the token is registered but not yet rated, `false` that the Screener does not have it.

### `/copies`
Every copy decision in force, across all assets, each with its `originalAssetId`. For building a swap list.
```
GET /v1/copies
→ { "poweredBy": "Najm Screener", "count": 1, "copies": [ { "originalAssetId": "SCCF-0104", "copyId": "SCCF-0104-C01", … } ] }
```

### `/changes?since={moment}`
What changed since a moment (a date `2026-12-01` or a UTC timestamp `2026-12-01T00:00:00Z`): every token whose published ruling was **approved** (new or re-reviewed) or **withdrawn** by the Scholar, or whose list of copies changed (`copies`).
```
GET /v1/changes?since=2026-12-01T00:00:00Z
→ {
    "poweredBy": "Najm Screener",
    "since": "2026-12-01T00:00:00.000Z",
    "until": "2026-12-02T03:00:12.441Z",
    "count": 2,
    "changes": [
      { "assetId": "SCCF-0210", "change": "approved", "changedAt": "2026-12-01T10:02:31.000Z", "ruling": { …record… } },
      { "assetId": "SCCF-0088", "change": "withdrawn", "changedAt": "2026-12-01T16:40:00.000Z", "ruling": { …previous record… } }
    ]
  }
```
- `change` is `approved`, `withdrawn`, `copies` (the record carries the new `copies` list), `inherited` (a token with `inheritsFrom` changed because its original's ruling changed, or because the Scholar confirmed its original) or `details` (the token's `name`, `ticker`, `coingeckoId` or CoinMarketCap id was corrected, for example after a rename or a contract migration; the record carries the new values, except the CoinMarketCap id, which is not served). Always match tokens by `assetId`.
- `ruling` is the record now in force: after a withdrawal it is the earlier approved ruling, or `null` if the token now has none (show "Not yet rated").
- Keep `until` and send it as `since` next time, exactly as received. A `since` in the future, or a date that does not exist, is refused with `400`. `until` stops a minute in the past, so a change made in the last minute arrives with the next sync. A change may occasionally arrive twice (replacing the record again is harmless); none is ever skipped.

### `/export.json` and `/export.csv`
Every current approved ruling in one file, with `generatedAt`, a `bookmark` for your first `/changes` call, a SHA-256 `fingerprint` of the `rulings` array, and the same hash as `contentHash` (`sha256:<fingerprint>`) (CSV: headers `X-SCCF-Date`, `X-SCCF-Bookmark`, `X-SCCF-Fingerprint`, `X-SCCF-Content-Hash`). Use it to confirm you hold an exact copy, and record it to show which set of rulings you used.

## 4. How to stay in sync (recommended)

1. **First load:** `GET /v1/export.json`. Store every record by `assetId`. Save `bookmark` as your bookmark, and `contentHash` as the set you loaded.
2. **Once a day:** `GET /v1/changes?since=<bookmark>`. For each change, replace your stored record for that `assetId` with `ruling` (or mark the token "Not yet rated" when `ruling` is `null`). Save `until` as the new bookmark.
3. **When a user asks about a token you don't hold:** `GET /v1/lookup?…` once, then cache the answer until your next daily sync.

Once a day is enough: rulings and copies change only when the Scholar decides. Please do not poll more often.

### If your app swaps or routes tokens

The Screener gives Shariah rulings; it does not verify contract addresses. A swapping app keeps its own list of verified contracts (checked on-chain for address, decimals and liquidity) and links each entry to a Screener `assetId`. Allow a token as input, output or any step of a route only when all three hold:

1. its contract is on your own verified list, on that `chainId`;
2. that entry links to an `assetId` directly (the asset's own deployment or a chain's native coin), or through a copy listed in that asset's `copies` with `inherits: true` (a copy with `inherits: false` is a different token: link it to its own `assetId`, if it has one);
3. that asset's current `status` is `Halal`.

**Gold and silver.** Never swap two tokens of the same `metal` directly for each other, as a whole swap or as one step of a route: a market price cannot guarantee equal weight. Selling gold for another asset and buying gold with that asset are two exchanges, and are allowed, also within one route. While a record of class `GOLD` has `metal: null`, treat it as the same metal as every other `GOLD` record.

`Doubtful`, `Haram`, `Haram: not an asset` and `Check the company` are never swappable. The Screener's `networks` and `referenceAddresses` are a cross-check for your list: flag any entry whose address differs from them.

## 5. Limits

- **1,000 requests per key per day (UTC).** A response counts as one request, plus one for every 50 records in it, so the full list (with or without filters) counts as about ten and a daily sync as one or two. Over the limit you get `429` until 00:00 UTC.
- The Scholar can see each key's last use and daily requests.

## 6. Status codes

| Code | Meaning |
| --- | --- |
| `200` | OK |
| `400` | A parameter is missing or malformed; the error says which. |
| `401` | Missing, wrong or revoked key. |
| `404` | No published ruling for that token (or date). |
| `429` | Daily limit reached. `Retry-After` gives the seconds until 00:00 UTC. |
| `503` | The service is temporarily unavailable. Keep using your stored copy and try again later (`Retry-After` gives the seconds). Do not remove or change any status because of an error. |

## 7. Versioning

Fields in version 1 will not be removed, renamed or change meaning. New fields may be added, so ignore fields you do not know. A breaking change would come as `/v2`, with notice, while `/v1` keeps working.

## 8. Display rules (summary)

- Show `status` with `usageLine`; show `footer`; show "Powered by Najm Screener".
- For preliminary records, always show `disclaimer`.
- Do not reword `usageLine`, `summary`, `tiles` or `footer`. You may choose which to show (for example the status and usage line in a list, the full summary on a detail screen).
- The rulings are Shariah opinions, not investment advice.
