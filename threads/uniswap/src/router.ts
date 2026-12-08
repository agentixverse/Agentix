import {
  concatHex,
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  keccak256,
  numberToHex,
  parseAbiParameters,
  type Address,
  type Hex,
} from "viem";
import { ERC20_ABI, FACTORY_ABI, MULTICALL3_ABI, QUOTER_V2_ABI, SWAP_ROUTER_02_ABI } from "./abi";
import {
  CHAINS,
  FEE_TIERS,
  POOL_INIT_CODE_HASH,
  ROUTER_ADDRESS_THIS,
  ZERO_ADDRESS,
  type SupportedChain,
} from "./chains";

export interface EvmProviderLike {
  request: (req: { method: string; params?: unknown[] }) => Promise<unknown>;
}

/** Deterministic Uniswap v3 pool address via CREATE2 (no RPC needed). */
export function computePoolAddress(factory: Address, tokenA: Address, tokenB: Address, fee: number): Address {
  const a = getAddress(tokenA);
  const b = getAddress(tokenB);
  const [token0, token1] = a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
  const salt = keccak256(
    encodeAbiParameters(parseAbiParameters("address, address, uint24"), [token0, token1, fee]),
  );
  const hash = keccak256(concatHex(["0xff", factory, salt, POOL_INIT_CODE_HASH]));
  return getAddress(`0x${hash.slice(26)}`);
}

/** Pack a Uniswap v3 path: token0 (20 bytes) + fee (3 bytes) + token1 (20 bytes) [+ ...]. */
export function encodeV3Path(tokens: Address[], fees: number[]): Hex {
  const parts: Hex[] = [];
  for (let i = 0; i < tokens.length; i++) {
    parts.push(getAddress(tokens[i]!) as Hex);
    if (i < fees.length) {
      parts.push(numberToHex(fees[i]!, { size: 3 }));
    }
  }
  return concatHex(parts);
}

export interface DiscoveredRoute {
  kind: "single" | "multi";
  fees: number[];
  pathTokens: Address[];
  poolAddress: Address;
}

/**
 * Probe direct pools (4 fee tiers) + 2-hop via WETH9 via a single Multicall3.aggregate3 call.
 */
export async function discoverRoutes(
  provider: EvmProviderLike,
  chain: SupportedChain,
  tokenIn: Address,
  tokenOut: Address,
): Promise<DiscoveredRoute[]> {
  const cfg = CHAINS[chain];
  const inAddr = getAddress(tokenIn);
  const outAddr = getAddress(tokenOut);
  const weth = getAddress(cfg.weth9);

  const calls: Array<{ target: Address; allowFailure: boolean; callData: Hex }> = [];
  for (const fee of FEE_TIERS) {
    calls.push({
      target: cfg.factory,
      allowFailure: true,
      callData: encodeFunctionData({ abi: FACTORY_ABI, functionName: "getPool", args: [inAddr, outAddr, fee] }),
    });
  }

  const canTwoHop = inAddr.toLowerCase() !== weth.toLowerCase() && outAddr.toLowerCase() !== weth.toLowerCase();
  if (canTwoHop) {
    for (const fee of FEE_TIERS) {
      calls.push({
        target: cfg.factory,
        allowFailure: true,
        callData: encodeFunctionData({ abi: FACTORY_ABI, functionName: "getPool", args: [inAddr, weth, fee] }),
      });
    }
    for (const fee of FEE_TIERS) {
      calls.push({
        target: cfg.factory,
        allowFailure: true,
        callData: encodeFunctionData({ abi: FACTORY_ABI, functionName: "getPool", args: [weth, outAddr, fee] }),
      });
    }
  }

  const raw = (await provider.request({
    method: "eth_call",
    params: [
      {
        to: cfg.multicall3,
        data: encodeFunctionData({ abi: MULTICALL3_ABI, functionName: "aggregate3", args: [calls] }),
      },
      "latest",
    ],
  })) as Hex;

  const decoded = decodeFunctionResult({
    abi: MULTICALL3_ABI,
    functionName: "aggregate3",
    data: raw,
  }) as ReadonlyArray<{ success: boolean; returnData: Hex }>;

  const parsePool = (idx: number): Address | null => {
    const r = decoded[idx];
    if (!r || !r.success || !r.returnData || r.returnData === "0x") return null;
    try {
      const addr = decodeFunctionResult({
        abi: FACTORY_ABI,
        functionName: "getPool",
        data: r.returnData,
      }) as Address;
      return addr.toLowerCase() === ZERO_ADDRESS ? null : getAddress(addr);
    } catch {
      return null;
    }
  };

  const routes: DiscoveredRoute[] = [];
  for (let i = 0; i < FEE_TIERS.length; i++) {
    const pool = parsePool(i);
    if (pool) {
      routes.push({
        kind: "single",
        fees: [FEE_TIERS[i]!],
        pathTokens: [inAddr, outAddr],
        poolAddress: pool,
      });
    }
  }

  if (canTwoHop) {
    const leg1: Array<{ fee: number; pool: Address }> = [];
    const leg2: Array<{ fee: number; pool: Address }> = [];
    for (let i = 0; i < FEE_TIERS.length; i++) {
      const p1 = parsePool(FEE_TIERS.length + i);
      if (p1) leg1.push({ fee: FEE_TIERS[i]!, pool: p1 });
      const p2 = parsePool(FEE_TIERS.length * 2 + i);
      if (p2) leg2.push({ fee: FEE_TIERS[i]!, pool: p2 });
    }
    for (const a of leg1) {
      for (const b of leg2) {
        routes.push({
          kind: "multi",
          fees: [a.fee, b.fee],
          pathTokens: [inAddr, weth, outAddr],
          poolAddress: a.pool,
        });
      }
    }
  }

  return routes;
}

export interface QuoteBestResult {
  route: DiscoveredRoute;
  amountOut: bigint;
}

/**
 * Quote all discovered routes via QuoterV2 (single Multicall3.aggregate3) and pick best amountOut.
 */
export async function quoteBestRoute(
  provider: EvmProviderLike,
  chain: SupportedChain,
  routes: DiscoveredRoute[],
  amountIn: bigint,
): Promise<QuoteBestResult | null> {
  if (routes.length === 0 || amountIn <= 0n) return null;
  const cfg = CHAINS[chain];
  const calls = routes.map((r) => {
    if (r.kind === "single") {
      return {
        target: cfg.quoterV2,
        allowFailure: true,
        callData: encodeFunctionData({
          abi: QUOTER_V2_ABI,
          functionName: "quoteExactInputSingle",
          args: [
            {
              tokenIn: r.pathTokens[0]!,
              tokenOut: r.pathTokens[1]!,
              amountIn,
              fee: r.fees[0]!,
              sqrtPriceLimitX96: 0n,
            },
          ],
        }),
      };
    }
    return {
      target: cfg.quoterV2,
      allowFailure: true,
      callData: encodeFunctionData({
        abi: QUOTER_V2_ABI,
        functionName: "quoteExactInput",
        args: [encodeV3Path(r.pathTokens, r.fees), amountIn],
      }),
    };
  });

  const raw = (await provider.request({
    method: "eth_call",
    params: [
      {
        to: cfg.multicall3,
        data: encodeFunctionData({ abi: MULTICALL3_ABI, functionName: "aggregate3", args: [calls] }),
      },
      "latest",
    ],
  })) as Hex;

  const decoded = decodeFunctionResult({
    abi: MULTICALL3_ABI,
    functionName: "aggregate3",
    data: raw,
  }) as ReadonlyArray<{ success: boolean; returnData: Hex }>;

  let best: QuoteBestResult | null = null;
  for (let i = 0; i < routes.length; i++) {
    const res = decoded[i];
    if (!res || !res.success || !res.returnData || res.returnData === "0x") continue;
    try {
      const fn = routes[i]!.kind === "single" ? "quoteExactInputSingle" : "quoteExactInput";
      const out = decodeFunctionResult({
        abi: QUOTER_V2_ABI,
        functionName: fn,
        data: res.returnData,
      }) as readonly [bigint, ...unknown[]];
      const amountOut = out[0];
      if (amountOut > 0n && (!best || amountOut > best.amountOut)) {
        best = { route: routes[i]!, amountOut };
      }
    } catch {
      // skip failed quote
    }
  }
  return best;
}

export async function quoteBestRouteExactOut(
  provider: EvmProviderLike,
  chain: SupportedChain,
  routes: DiscoveredRoute[],
  amountOut: bigint,
): Promise<{ route: DiscoveredRoute; amountIn: bigint } | null> {
  if (routes.length === 0 || amountOut <= 0n) return null;
  const cfg = CHAINS[chain];
  const calls = routes.map((r) => {
    if (r.kind === "single") {
      return {
        target: cfg.quoterV2,
        allowFailure: true,
        callData: encodeFunctionData({
          abi: QUOTER_V2_ABI,
          functionName: "quoteExactOutputSingle",
          args: [
            {
              tokenIn: r.pathTokens[0]!,
              tokenOut: r.pathTokens[1]!,
              amount: amountOut,
              fee: r.fees[0]!,
              sqrtPriceLimitX96: 0n,
            },
          ],
        }),
      };
    }
    const revTokens = [...r.pathTokens].reverse();
    const revFees = [...r.fees].reverse();
    return {
      target: cfg.quoterV2,
      allowFailure: true,
      callData: encodeFunctionData({
        abi: QUOTER_V2_ABI,
        functionName: "quoteExactOutput",
        args: [encodeV3Path(revTokens, revFees), amountOut],
      }),
    };
  });

  const raw = (await provider.request({
    method: "eth_call",
    params: [
      {
        to: cfg.multicall3,
        data: encodeFunctionData({ abi: MULTICALL3_ABI, functionName: "aggregate3", args: [calls] }),
      },
      "latest",
    ],
  })) as Hex;

  const decoded = decodeFunctionResult({
    abi: MULTICALL3_ABI,
    functionName: "aggregate3",
    data: raw,
  }) as ReadonlyArray<{ success: boolean; returnData: Hex }>;

  let best: { route: DiscoveredRoute; amountIn: bigint } | null = null;
  for (let i = 0; i < routes.length; i++) {
    const res = decoded[i];
    if (!res || !res.success || !res.returnData || res.returnData === "0x") continue;
    try {
      const fn = routes[i]!.kind === "single" ? "quoteExactOutputSingle" : "quoteExactOutput";
      const out = decodeFunctionResult({
        abi: QUOTER_V2_ABI,
        functionName: fn,
        data: res.returnData,
      }) as readonly [bigint, ...unknown[]];
      const amountIn = out[0];
      if (amountIn > 0n && (!best || amountIn < best.amountIn)) {
        best = { route: routes[i]!, amountIn };
      }
    } catch {
      // skip failed quote
    }
  }
  return best;
}

export async function readTokenDecimals(provider: EvmProviderLike, token: Address): Promise<number> {
  const raw = (await provider.request({
    method: "eth_call",
    params: [
      {
        to: token,
        data: encodeFunctionData({ abi: ERC20_ABI, functionName: "decimals" }),
      },
      "latest",
    ],
  })) as Hex;
  const dec = decodeFunctionResult({ abi: ERC20_ABI, functionName: "decimals", data: raw });
  return Number(dec);
}

export interface ParsedTradeLimits {
  chain: SupportedChain;
  maxIn: bigint;
  minOut: bigint;
  expiry: number;
  inAsset: string;
  outAsset: string;
  exact: "in" | "out";
}

export function parseTradeLimits(limits: Record<string, unknown> | undefined, expectedChain: SupportedChain): ParsedTradeLimits {
  if (!limits || typeof limits !== "object") {
    throw new Error("missing swap limits");
  }
  const maxIn = BigInt(String(limits.max_in ?? "0"));
  const minOut = BigInt(String(limits.min_out ?? "0"));
  const expiry = Number(limits.expiry ?? 0);
  if (maxIn <= 0n) throw new Error("limits.max_in must be positive");
  if (minOut <= 0n) throw new Error("limits.min_out must be positive (never zero)");
  if (!Number.isFinite(expiry) || expiry <= 0) throw new Error("limits.expiry must be a positive unix timestamp");
  return {
    chain: expectedChain,
    maxIn,
    minOut,
    expiry: Math.floor(expiry),
    inAsset: String(limits.in_asset ?? ""),
    outAsset: String(limits.out_asset ?? ""),
    exact: limits.exact === "out" ? "out" : "in",
  };
}

export interface BuildSwapInput {
  chain: SupportedChain;
  orbAddress: Address;
  route: DiscoveredRoute;
  exact: "in" | "out";
  nativeIn: boolean;
  nativeOut: boolean;
  amountInMax: bigint;
  amountOutMin: bigint;
  deadline: bigint;
}

export interface WalletCall {
  to: Address;
  data: Hex;
  value?: Hex;
}

/**
 * Build SwapRouter02 calls wrapped in `multicall(deadline, [...])`.
 * Prepends ERC-20 `approve(SwapRouter02, amountInMax)` when `nativeIn === false`.
 */
export function buildSwapCalls(input: BuildSwapInput): WalletCall[] {
  const cfg = CHAINS[input.chain];
  const recipient: Address = input.nativeOut ? ROUTER_ADDRESS_THIS : getAddress(input.orbAddress);
  const innerCalls: Hex[] = [];

  if (input.exact === "in") {
    if (input.route.kind === "single") {
      innerCalls.push(
        encodeFunctionData({
          abi: SWAP_ROUTER_02_ABI,
          functionName: "exactInputSingle",
          args: [
            {
              tokenIn: input.route.pathTokens[0]!,
              tokenOut: input.route.pathTokens[1]!,
              fee: input.route.fees[0]!,
              recipient,
              amountIn: input.amountInMax,
              amountOutMinimum: input.amountOutMin,
              sqrtPriceLimitX96: 0n,
            },
          ],
        }),
      );
    } else {
      innerCalls.push(
        encodeFunctionData({
          abi: SWAP_ROUTER_02_ABI,
          functionName: "exactInput",
          args: [
            {
              path: encodeV3Path(input.route.pathTokens, input.route.fees),
              recipient,
              amountIn: input.amountInMax,
              amountOutMinimum: input.amountOutMin,
            },
          ],
        }),
      );
    }
  } else {
    if (input.route.kind === "single") {
      innerCalls.push(
        encodeFunctionData({
          abi: SWAP_ROUTER_02_ABI,
          functionName: "exactOutputSingle",
          args: [
            {
              tokenIn: input.route.pathTokens[0]!,
              tokenOut: input.route.pathTokens[1]!,
              fee: input.route.fees[0]!,
              recipient,
              amountOut: input.amountOutMin,
              amountInMaximum: input.amountInMax,
              sqrtPriceLimitX96: 0n,
            },
          ],
        }),
      );
    } else {
      // CRITICAL: exactOutput path is REVERSED: [tokenOut, fee2, WETH, fee1, tokenIn]
      const revTokens = [...input.route.pathTokens].reverse();
      const revFees = [...input.route.fees].reverse();
      innerCalls.push(
        encodeFunctionData({
          abi: SWAP_ROUTER_02_ABI,
          functionName: "exactOutput",
          args: [
            {
              path: encodeV3Path(revTokens, revFees),
              recipient,
              amountOut: input.amountOutMin,
              amountInMaximum: input.amountInMax,
            },
          ],
        }),
      );
    }
  }

  if (input.nativeOut) {
    innerCalls.push(
      encodeFunctionData({
        abi: SWAP_ROUTER_02_ABI,
        functionName: "unwrapWETH9",
        args: [input.amountOutMin, getAddress(input.orbAddress)],
      }),
    );
  }

  if (input.nativeIn && input.exact === "out") {
    innerCalls.push(
      encodeFunctionData({
        abi: SWAP_ROUTER_02_ABI,
        functionName: "refundETH",
        args: [],
      }),
    );
  }

  const multicallData = encodeFunctionData({
    abi: SWAP_ROUTER_02_ABI,
    functionName: "multicall",
    args: [input.deadline, innerCalls],
  });

  const calls: WalletCall[] = [];
  if (!input.nativeIn) {
    calls.push({
      to: input.route.pathTokens[0]!,
      data: encodeFunctionData({
        abi: ERC20_ABI,
        functionName: "approve",
        args: [cfg.swapRouter02, input.amountInMax],
      }),
      value: "0x0",
    });
  }

  calls.push({
    to: cfg.swapRouter02,
    data: multicallData,
    value: input.nativeIn ? (`0x${input.amountInMax.toString(16)}` as Hex) : "0x0",
  });

  // Decision 74 & 84: clear any residual allowance when an exact-out swap spends less than amountInMax.
  if (!input.nativeIn && input.exact === "out") {
    calls.push({
      to: input.route.pathTokens[0]!,
      data: encodeFunctionData({
        abi: ERC20_ABI,
        functionName: "approve",
        args: [cfg.swapRouter02, 0n],
      }),
      value: "0x0",
    });
  }

  return calls;
}

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const WETH_DEPOSIT_TOPIC = "0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c";
const WETH_WITHDRAWAL_TOPIC = "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65";

export function mapCallsStatus(statusRes: unknown): {
  state: "resting" | "filled" | "rejected";
  reason?: string;
  receipts: Array<Record<string, unknown>>;
} {
  const rec = (statusRes && typeof statusRes === "object" ? statusRes : {}) as Record<string, unknown>;
  const code = Number(rec.status ?? 100);
  const receipts = Array.isArray(rec.receipts) ? (rec.receipts as Array<Record<string, unknown>>) : [];
  if (code === 200) return { state: "filled", receipts };
  if (code >= 400) return { state: "rejected", reason: `batch status ${code}`, receipts };
  return { state: "resting", receipts };
}

export function decodeReceiptFill(input: {
  chain: SupportedChain;
  receipts: Array<Record<string, unknown>>;
  orbAddress: string;
  side: "buy" | "sell";
  inAssetId: string;
  inTokenAddr: string;
  inDecimals: number;
  outAssetId: string;
  outTokenAddr: string;
  outDecimals: number;
}): {
  filled: { amount: string; asset: string; decimals: number };
  price: string;
  fee?: { amount: string; asset: string; decimals: number };
  moved: Array<{ amount: string; asset: string; decimals: number }>;
} {
  const cfg = CHAINS[input.chain];
  const orbLower = input.orbAddress.toLowerCase();
  const wethLower = cfg.weth9.toLowerCase();
  const inLower = input.inTokenAddr.toLowerCase();
  const outLower = input.outTokenAddr.toLowerCase();

  let spent = 0n;
  let received = 0n;
  let feeWei = 0n;

  for (const r of input.receipts) {
    const gasUsed = BigInt(String(r.gasUsed ?? "0x0"));
    const gasPrice = BigInt(String(r.effectiveGasPrice ?? r.gasPrice ?? "0x0"));
    const l1Fee = BigInt(String(r.l1Fee ?? "0x0"));
    feeWei += gasUsed * gasPrice + l1Fee;

    const logs = Array.isArray(r.logs) ? (r.logs as Array<Record<string, unknown>>) : [];
    for (const log of logs) {
      const addr = String(log.address ?? "").toLowerCase();
      const topics = Array.isArray(log.topics) ? log.topics.map((t) => String(t).toLowerCase()) : [];
      const data = String(log.data ?? "0x0");
      const val = data && data !== "0x" ? BigInt(data) : 0n;

      if (topics[0] === TRANSFER_TOPIC && topics.length >= 3) {
        const from = `0x${topics[1]!.slice(-40)}`;
        const to = `0x${topics[2]!.slice(-40)}`;
        if (addr === inLower && from === orbLower && to !== orbLower) spent += val;
        if (addr === outLower && to === orbLower && from !== orbLower) received += val;
      } else if (addr === wethLower && topics[0] === WETH_DEPOSIT_TOPIC) {
        if (inLower === ZERO_ADDRESS) spent += val;
      } else if (addr === wethLower && topics[0] === WETH_WITHDRAWAL_TOPIC) {
        if (outLower === ZERO_ADDRESS) received += val;
      }
    }
  }

  if (spent === 0n || received === 0n) {
    throw new Error(`receipt missing swap transfer logs (spent=${spent}, received=${received})`);
  }

  const baseAmt = input.side === "buy" ? received : spent;
  const baseAssetId = input.side === "buy" ? input.outAssetId : input.inAssetId;
  const baseDecimals = input.side === "buy" ? input.outDecimals : input.inDecimals;
  const quoteAmt = input.side === "buy" ? spent : received;
  const quoteDecimals = input.side === "buy" ? input.inDecimals : input.outDecimals;

  const baseNum = Number(baseAmt) / 10 ** baseDecimals;
  const quoteNum = Number(quoteAmt) / 10 ** quoteDecimals;
  const price = baseNum > 0 ? (quoteNum / baseNum).toFixed(Math.min(8, quoteDecimals)) : "0";

  const nativeAssetId = `native:${input.chain}`;
  const movedMap = new Map<string, { amount: bigint; decimals: number }>();
  const addMove = (asset: string, decimals: number, delta: bigint) => {
    const prev = movedMap.get(asset);
    movedMap.set(asset, { amount: (prev?.amount ?? 0n) + delta, decimals });
  };
  addMove(input.inAssetId, input.inDecimals, -spent);
  addMove(input.outAssetId, input.outDecimals, received);
  if (feeWei > 0n) addMove(nativeAssetId, 18, -feeWei);
  const moved = [...movedMap.entries()]
    .filter(([, v]) => v.amount !== 0n)
    .map(([asset, v]) => ({ amount: v.amount.toString(), asset, decimals: v.decimals }));

  return {
    filled: {
      amount: baseAmt.toString(),
      asset: baseAssetId,
      decimals: baseDecimals,
    },
    price,
    ...(feeWei > 0n
      ? { fee: { amount: feeWei.toString(), asset: nativeAssetId, decimals: 18 } }
      : {}),
    moved,
  };
}
