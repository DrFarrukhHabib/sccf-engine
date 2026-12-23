/**
 * Helps the Scholar decide on a token he has never seen: every web address can be opened, the rule in play is shown
 * beside the question, and the pages to check for himself are gathered in one place.
 */
import { chainIdFor } from "../chains";
import { CODE_BY_ID, SECTIONS } from "../rulebook";
import { Status } from "./layout";

/** A link target only if it is a plain web address; anything else (a script link) is never made clickable. */
export const safeUrl = (u: unknown): string | null => (typeof u === "string" && /^https?:\/\/[^\s"'<>]+$/i.test(u.trim()) ? u.trim() : null);

/** The site's name, so a link says where it leads. */
export const siteName = (url: string): string => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

const Out = ({ url, children, cls }: { url: string; children: any; cls?: string }) =>
  <a class={cls} href={url} target="_blank" rel="noopener noreferrer">{children}</a>;

/** A source as a small button carrying the site's name. */
export const SourceLink = ({ url, label }: { url: unknown; label?: string }) => {
  const u = safeUrl(url);
  return u ? <Out url={u} cls="src">{label ?? siteName(u)} ↗</Out> : null;
};

// Full addresses, and bare site names such as "titanstap.io/docs". Not the part of an email after the @.
const WEB = /(https?:\/\/[^\s"'<>]+|(?<![@\w.\/-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|org|io|xyz|finance|network|fi|app|gg|net|co|foundation|ai|fun|money|exchange|tech|dev|info|world|games|market|markets|trade)\b(?:\/[^\s"'<>]*)?)/gi;

/** Text with every web address in it turned into a link. Punctuation that ends the sentence stays outside the link. */
export const RichText = ({ text }: { text: unknown }) => {
  const parts = String(text ?? "").split(WEB);
  return <>{parts.map((p, i) => {
    if (i % 2 === 0) return p;
    let end = p.replace(/[.,;:!?]+$/, "");
    if (end.endsWith(")") && !end.includes("(")) end = end.replace(/\)+[.,;:!?]*$/, "");
    const url = safeUrl(/^https?:/i.test(end) ? end : `https://${end}`);
    return url ? <><Out url={url}>{end}</Out>{p.slice(end.length)}</> : p;
  })}</>;
};

const EXPLORER: Record<number, string> = {
  1: "https://etherscan.io/token/", 10: "https://optimistic.etherscan.io/token/", 56: "https://bscscan.com/token/",
  137: "https://polygonscan.com/token/", 8453: "https://basescan.org/token/", 42161: "https://arbiscan.io/token/",
};

/** The token's page on its chain's public explorer, where one is known. A native coin has no such page. */
export function explorerUrl(network: string | number, address: string): string | null {
  const id = typeof network === "number" ? network : chainIdFor(network);
  if (id !== null && EXPLORER[id] && /^0x[0-9a-f]{40}$/i.test(address) && !/^0xe{40}$/i.test(address)) return EXPLORER[id] + address;
  if (typeof network === "string" && /^solana$/i.test(network.trim()) && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return `https://solscan.io/token/${address}`;
  return null;
}

export const Address = ({ network, address }: { network: string | number; address: string }) => {
  const url = explorerUrl(network, address);
  return url ? <Out url={url}><code>{address}</code> ↗</Out> : <code>{address}</code>;
};

/** A source as stored with an answer: a web page, or an earlier answer of the Scholar's own. */
export const AnySource = ({ source }: { source: unknown }) =>
  safeUrl(source) ? <SourceLink url={source} />
    : /^scholar-answer:/.test(String(source ?? "")) ? <span class="muted">Your earlier answer</span>
    : <>{source ?? ""}</>;

export interface Place { label?: string; url: string; lookFor?: string }

/** The pages he can open to check for himself, each once, with what to look for there. */
export const CheckYourself = ({ places, coingeckoId }: { places: Place[]; coingeckoId?: string | null }) => {
  const byUrl = new Map<string, Place>();
  for (const p of places) {
    const url = safeUrl(p.url);
    if (!url) continue;
    const had = byUrl.get(url);
    if (!had) byUrl.set(url, { ...p, url });
    else if (p.lookFor && !had.lookFor?.includes(p.lookFor)) had.lookFor = had.lookFor ? `${had.lookFor} ${p.lookFor}` : p.lookFor;
  }
  if (coingeckoId && /^[\w-]+$/.test(coingeckoId))
    byUrl.set("cg", { label: "CoinGecko", url: `https://www.coingecko.com/en/coins/${coingeckoId}`, lookFor: "The token's market page, with its official website and social links." });
  if (byUrl.size === 0) return null;
  return (
    <div class="own-check">
      <p class="lbl">Check it yourself</p>
      <ul>{[...byUrl.values()].map((p) => <li><SourceLink url={p.url} label={p.label} /><span>{p.lookFor ?? ""}</span></li>)}</ul>
    </div>
  );
};

export interface Rule { checkId?: string; wording?: string; explanation?: string }

const CODE = /\b(H[12]|D[1-5]|R[1-57]|S1)\b/g;

/** The rulebook beside the decision: the rule in plain words, its exact wording, and what each result named here means. */
export const RuleBox = ({ rule, mentions, open = false }: { rule?: Rule | null; mentions: (string | null | undefined)[]; open?: boolean }) => {
  const codes = [...new Set(mentions.flatMap((m) => String(m ?? "").match(CODE) ?? []))].filter((c) => CODE_BY_ID[c]);
  const key = rule?.checkId?.split("-")[0];
  if (!rule?.wording && codes.length === 0) return null;
  const exact = (
    <>
      {rule?.wording && <p>The rulebook asks: <q>{rule.wording}</q></p>}
      {codes.length > 0 && <ul>{codes.map((c) => <li><Status status={CODE_BY_ID[c].status} code={c} /> <b>{CODE_BY_ID[c].name}.</b> {CODE_BY_ID[c].when}</li>)}</ul>}
      {key && SECTIONS[key] && <p><a class="src" href={`/desk/rulebook#table-${key}`} target="_blank">Rulebook: {SECTIONS[key].name}</a></p>}
    </>
  );
  // The rule in plain words comes first; its exact wording and the meaning of the codes are one click away.
  return (
    <div class="rulebox">
      <p class="lbl">What your rulebook says</p>
      {rule?.explanation && <p>{rule.explanation}</p>}
      {open || !rule?.explanation ? exact : <details><summary>The exact wording</summary>{exact}</details>}
    </div>
  );
};
