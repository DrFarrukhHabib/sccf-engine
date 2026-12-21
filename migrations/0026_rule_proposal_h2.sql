-- Rule proposal of 21 December 2026, agreed in principle by the Scholar the same day: a token that is Halal but has an
-- optional haram feature users must avoid is coded H2 in every table, as exchange tokens already are (EXCH-5).
-- Added only to a database that holds tokens (the live one), so an empty database made for a restore stays empty.
-- Only the proposal is added here. The catalog changes in a separate update, after he approves it on the Rule changes tab.
INSERT INTO rule_proposals (id, title, where_text, current, proposed, reason, affects) SELECT
  'r-2026-12-21-h2-use-conditions',
  'Halal with a condition (H2) wherever users must avoid a feature',
  'Eight tables: native coins (NATIVE), liquid staking (LST), real-world-asset platforms (RWA), utility tokens (UTIL), gaming tokens (GAME), fan tokens (FAN), social or creator tokens (SOCIAL) and NFTs (NFT). One new line in each, just before its last line ("Otherwise: Halal, H1").',
  'These tables can only end in plain Halal (H1). When a token is Halal but has a feature users must avoid (interest-paying staking, betting, blind boxes, interest-based lending), the condition is written in the users'' text only, and the code stays H1. Exchange and launchpad tokens get H2 for the same kind of condition (EXCH-5, LAUNCH-2).',
  'New line in each of the eight tables: "Does the token or its platform offer an optional feature that is not permissible, which users can avoid, and on which the token''s value does not depend (for example interest-paying staking, betting, blind boxes, or interest-based lending)?" Yes: Halal, H2: avoid that feature, named in the users'' text. Not found: go on to the last line. All earlier lines keep priority, so a haram or doubtful finding still decides first. Rules that apply to every token of a kind, such as "do not lend native coins at a stipulated increase", do not count as such a feature.',
  'The same kind of condition should carry the same code in every table, so that H2 always means "Halal, with something to avoid". The status stays Halal, users see no codes, and the protocol uses only the status, so swaps are not affected.',
  'New reviews, and tokens at their normal re-review, only (Scholar''s decision, 21 December 2026). No published ruling is reopened or re-coded now; for example MindWaveDAO (NILA) stays H1 until its next re-review.'
WHERE EXISTS (SELECT 1 FROM assets);
