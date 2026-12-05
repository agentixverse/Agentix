import type { Caip2 } from "../provider";
import { evm } from "./evm";
import { solana } from "./solana";
import type { ChainType } from "./types";

export * from "./types";
export * from "./evm";
export * from "./solana";

const REGISTRY = new Map<string, ChainType<any, any, any, any>>([
  [evm.namespace, evm],
  [solana.namespace, solana],
]);

/** Returns the ChainType module for a CAIP-2 chain id's namespace, or throws a clear error. */
export function chainTypeOf(chain: Caip2): ChainType<any, any, any, any> {
  const sep = chain.indexOf(":");
  const namespace = sep === -1 ? chain : chain.slice(0, sep);
  const ct = REGISTRY.get(namespace);
  if (!ct) {
    throw new Error(`Unsupported chain type namespace "${namespace}" for chain "${chain}"`);
  }
  return ct;
}

/** Lists all registered ChainType modules. */
export function listChainTypes(): ChainType<any, any, any, any>[] {
  return [...REGISTRY.values()];
}
