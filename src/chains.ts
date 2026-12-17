/**
 * The protocol's six swap chains and the network names that mean each one (token identity, design of 17 December 2026).
 * Only these chains carry a chainId (EIP-155). Every other network keeps its name and has no chainId.
 * Names that look close but are other chains (Arbitrum Nova, Polygon zkEVM, opBNB, BNB Beacon Chain, testnets) are
 * deliberately absent, so they never map to a swap chain.
 */
export interface SwapChain { chainId: number; name: string; nativeCoin: string; aliases: string[] }

export const SWAP_CHAINS: readonly SwapChain[] = [
  { chainId: 1, name: "Ethereum", nativeCoin: "ETH", aliases: ["ethereum", "ethereum mainnet", "eth", "erc-20", "erc20"] },
  { chainId: 10, name: "Optimism", nativeCoin: "ETH", aliases: ["optimism", "op mainnet", "op"] },
  { chainId: 56, name: "BNB Chain", nativeCoin: "BNB", aliases: ["bnb chain", "bnb smart chain", "bsc", "bep-20", "bep20"] },
  { chainId: 137, name: "Polygon PoS", nativeCoin: "POL", aliases: ["polygon", "polygon pos", "matic"] },
  { chainId: 8453, name: "Base", nativeCoin: "ETH", aliases: ["base", "base mainnet"] },
  { chainId: 42161, name: "Arbitrum One", nativeCoin: "ETH", aliases: ["arbitrum", "arbitrum one"] },
];

const BY_ALIAS = new Map(SWAP_CHAINS.flatMap((c) => c.aliases.map((a) => [a, c.chainId] as const)));
const IDS = new Set(SWAP_CHAINS.map((c) => c.chainId));

/** Lowercase, with runs of spaces collapsed. "Polygon  PoS " and "polygon pos" are the same name. */
const norm = (network: string) => network.trim().toLowerCase().replace(/\s+/g, " ");

/** The chainId of a network name, or null when the name is not one of the six swap chains. */
export function chainIdFor(network: string): number | null {
  return BY_ALIAS.get(norm(network)) ?? null;
}

/** Whether a number is one of the six swap chains' ids. */
export const isSwapChainId = (id: number) => IDS.has(id);

/**
 * An address as served. On a swap chain a hex contract address is lowercased (the protocol's format); anything else,
 * such as `native` or an address on another network (Solana addresses are case-sensitive), is kept exactly as stored.
 */
export function servedAddress(chainId: number | null, address: string): string {
  return chainId !== null && /^0x[0-9a-fA-F]{40}$/.test(address) ? address.toLowerCase() : address;
}
