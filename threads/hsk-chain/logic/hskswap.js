/**
 * HSKSwap (Uniswap v3 fork) calldata builders & receipt fill decoders for HashKey Chain mainnet (eip155:177).
 * Handles WHSK<->USDT atomic [approve, exactInputSingle], native HSK out via
 * multicall([exactInputSingle(recipient=router), unwrapWETH9(min_out, orb)]) (H20),
 * and native HSK in via exactInputSingle with value=max_in.
 */

export const SWAP_ROUTER = "0x56d15cF00b5D853D6eE4CbB1463E6DAD2899fBf5";
export const QUOTER_V2 = "0x1095A23A4812185344D9abd5143191D8a3A7E36f";
export const WHSK = "0xB210D2120d57b758EE163cFfb43e73728c471Cf1";
export const USDT = "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029";
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
export const POOL_FEE = 3000;

export const SELECTOR_APPROVE = "0x095ea7b3";
export const SELECTOR_EXACT_INPUT_SINGLE = "0x414bf389";
export const SELECTOR_EXACT_OUTPUT_SINGLE = "0xdb3e2198";
export const SELECTOR_REFUND_ETH = "0x12210e8a";
export const SELECTOR_UNWRAP_WETH9 = "0x49404b7c";
export const SELECTOR_MULTICALL = "0xac9650d8";

const ERC20_TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
// WETH9 (WHSK): Deposit(address indexed dst, uint wad) and Withdrawal(address indexed src, uint wad).
const WETH_DEPOSIT_TOPIC = "0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c";
const WETH_WITHDRAWAL_TOPIC = "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65";

function padHex(hex, bytes = 32) {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  return clean.toLowerCase().padStart(bytes * 2, "0");
}

function encodeAddress(addr) {
  if (typeof addr !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(addr)) {
    throw new Error(`Invalid address: ${addr}`);
  }
  return padHex(addr, 32);
}

function encodeUint(val) {
  const n = typeof val === "bigint" ? val : BigInt(val);
  if (n < 0n) throw new Error(`Negative uint: ${val}`);
  return padHex(n.toString(16), 32);
}

/** ERC-20 approve(address spender, uint256 amount) */
export function encodeApprove(spender, amount) {
  return SELECTOR_APPROVE + encodeAddress(spender) + encodeUint(amount);
}

/**
 * Uniswap v3 SwapRouter exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))
 * Struct ExactInputSingleParams is a static tuple of 8 words.
 */
export function encodeExactInputSingle({
  tokenIn,
  tokenOut,
  fee = POOL_FEE,
  recipient,
  deadline,
  amountIn,
  amountOutMinimum,
  sqrtPriceLimitX96 = 0n,
}) {
  return (
    SELECTOR_EXACT_INPUT_SINGLE +
    encodeAddress(tokenIn) +
    encodeAddress(tokenOut) +
    encodeUint(fee) +
    encodeAddress(recipient) +
    encodeUint(deadline) +
    encodeUint(amountIn) +
    encodeUint(amountOutMinimum) +
    encodeUint(sqrtPriceLimitX96)
  );
}

/**
 * Uniswap v3 SwapRouter exactOutputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160)):
 * buys exactly `amountOut`, spending at most `amountInMaximum`.
 */
export function encodeExactOutputSingle({
  tokenIn,
  tokenOut,
  fee = POOL_FEE,
  recipient,
  deadline,
  amountOut,
  amountInMaximum,
  sqrtPriceLimitX96 = 0n,
}) {
  return (
    SELECTOR_EXACT_OUTPUT_SINGLE +
    encodeAddress(tokenIn) +
    encodeAddress(tokenOut) +
    encodeUint(fee) +
    encodeAddress(recipient) +
    encodeUint(deadline) +
    encodeUint(amountOut) +
    encodeUint(amountInMaximum) +
    encodeUint(sqrtPriceLimitX96)
  );
}

/** Uniswap v3 PeripheryPayments unwrapWETH9(uint256 amountMinimum, address recipient) */
export function encodeUnwrapWETH9(amountMinimum, recipient) {
  return SELECTOR_UNWRAP_WETH9 + encodeUint(amountMinimum) + encodeAddress(recipient);
}

/** Uniswap v3 Multicall multicall(bytes[] data) */
export function encodeMulticall(callsHex) {
  const encodedItems = callsHex.map((hex) => {
    const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
    const byteLen = clean.length / 2;
    const paddedLen = Math.ceil(byteLen / 32) * 32;
    return encodeUint(byteLen) + clean.padEnd(paddedLen * 2, "0");
  });

  const count = encodedItems.length;
  let offset = count * 32;
  const offsets = [];
  for (const item of encodedItems) {
    offsets.push(encodeUint(offset));
    offset += item.length / 2;
  }

  return SELECTOR_MULTICALL + encodeUint(32) + encodeUint(count) + offsets.join("") + encodedItems.join("");
}

/**
 * Builds the EIP-5792 `wallet_sendCalls` call list for an HSKSwap market swap from the door's `limits`.
 * `exact: "in"` (the default) spends exactly `max_in` for at least `min_out` (exactInputSingle). `exact: "out"`,
 * a buy sized in the coin bought, buys exactly `min_out` for at most `max_in` (exactOutputSingle), so it never
 * spends the slippage it was allowed. Native HSK out goes through the router and `unwrapWETH9`; native HSK in
 * is sent as value, and on an exact-out swap `refundETH` returns what wasn't spent.
 */
export function buildSwapCalls({ inAsset, outAsset, amountIn, minOut, expiry, orbAddress, fee = POOL_FEE, exact = "in" }) {
  const amtIn = typeof amountIn === "bigint" ? amountIn : BigInt(amountIn);
  const amtMinOut = typeof minOut === "bigint" ? minOut : BigInt(minOut);
  const deadline = typeof expiry === "bigint" ? expiry : BigInt(expiry);
  if (exact !== "in" && exact !== "out") throw new Error(`unknown exact side: ${exact}`);

  const inIsNative = String(inAsset).toLowerCase() === ZERO_ADDRESS;
  const outIsNative = String(outAsset).toLowerCase() === ZERO_ADDRESS;
  const tokenIn = inIsNative ? WHSK : inAsset;
  const tokenOut = outIsNative ? WHSK : outAsset;
  const recipient = outIsNative ? SWAP_ROUTER : orbAddress;

  const swapData =
    exact === "out"
      ? encodeExactOutputSingle({ tokenIn, tokenOut, fee, recipient, deadline, amountOut: amtMinOut, amountInMaximum: amtIn })
      : encodeExactInputSingle({ tokenIn, tokenOut, fee, recipient, deadline, amountIn: amtIn, amountOutMinimum: amtMinOut });

  const routerCalls = [swapData];
  if (outIsNative) routerCalls.push(encodeUnwrapWETH9(amtMinOut, orbAddress));
  if (inIsNative && exact === "out") routerCalls.push(SELECTOR_REFUND_ETH);
  const routerData = routerCalls.length > 1 ? encodeMulticall(routerCalls) : swapData;
  const routerCall = { to: SWAP_ROUTER, data: routerData, value: inIsNative ? "0x" + amtIn.toString(16) : "0x0" };

  if (inIsNative) return [routerCall];
  const calls = [{ to: inAsset, data: encodeApprove(SWAP_ROUTER, amtIn), value: "0x0" }, routerCall];
  // Decision 74 & 84: clear any residual allowance when an exact-out swap spends less than amountInMaximum.
  if (exact === "out") {
    calls.push({ to: inAsset, data: encodeApprove(SWAP_ROUTER, 0n), value: "0x0" });
  }
  return calls;
}

/**
 * Validates door-supplied swap limits (`max_in`, `min_out`, `expiry`) before building calldata.
 * Never falls back to `min_out = "0"` or `max_in = size`; throws via `SaysCtor(..., { kind: "rejected" })`.
 */
export function parseTradeLimits(limits, SaysCtor) {
  const reject = (msg) => {
    if (SaysCtor) throw new SaysCtor(msg, { kind: "rejected" });
    const err = new Error(msg);
    err.kind = "rejected";
    throw err;
  };
  if (
    !limits ||
    typeof limits !== "object" ||
    typeof limits.max_in !== "string" ||
    !limits.max_in ||
    typeof limits.min_out !== "string" ||
    !limits.min_out ||
    typeof limits.expiry !== "number"
  ) {
    reject("trade refused: door swap limits (max_in, min_out, expiry) are required");
  }
  let amountIn;
  let minOut;
  try {
    amountIn = BigInt(limits.max_in);
    minOut = BigInt(limits.min_out);
  } catch {
    reject("trade refused: invalid door swap limits");
  }
  if (amountIn <= 0n || minOut <= 0n) {
    reject("trade refused: door swap limits must be positive");
  }
  return {
    amountIn,
    minOut,
    expiry: BigInt(limits.expiry),
    inAsset: typeof limits.in_asset === "string" ? limits.in_asset : null,
    outAsset: typeof limits.out_asset === "string" ? limits.out_asset : null,
    exact: limits.exact === "out" ? "out" : "in",
  };
}

/**
 * Maps EIP-5792 `wallet_getCallsStatus` response to `tool.trade.output.schema.json` states:
 *   - `"filled"`: status 200 with >= 1 receipt and every receipt status !== "0x0"
 *   - `"rejected"`: status >= 400 or any receipt reverted ("0x0")
 *   - `"resting"`: status 100 / still in flight (never emits schema-invalid `"pending"` or `"failed"`)
 */
export function mapCallsStatus(res) {
  const receipts = Array.isArray(res?.receipts) ? res.receipts : [];
  const anyReverted = receipts.some((r) => String(r?.status ?? "").toLowerCase() === "0x0");
  if (anyReverted || (typeof res?.status === "number" && res.status >= 400)) {
    return { state: "rejected", receipts, reason: anyReverted ? "on-chain transaction reverted" : `wallet batch failed (status ${res?.status})` };
  }
  if (res?.status === 200 && receipts.length > 0) {
    return { state: "filled", receipts };
  }
  return { state: "resting", receipts };
}

function formatRatioDecimal(numerator, denominator, places = 8) {
  if (denominator <= 0n || numerator <= 0n) return "0";
  const scale = 10n ** BigInt(places);
  const scaled = (numerator * scale + denominator / 2n) / denominator;
  const whole = scaled / scale;
  const frac = (scaled % scale).toString().padStart(places, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/**
 * Decodes ERC-20 Transfer logs + total receipt gas fee (L2 + L1) from EIP-5792 receipts into
 * schema-valid `filled`, `price`, `fee`, and `moved` fields for `tool.trade.output.schema.json`.
 */
export function decodeReceiptFill({
  receipts,
  orbAddress,
  side,
  inAssetId,
  inTokenAddr,
  inDecimals,
  outAssetId,
  outTokenAddr,
  outDecimals,
  feeAssetId = "native:eip155:177",
}) {
  const acct = String(orbAddress).toLowerCase();
  const inAddr = String(inTokenAddr).toLowerCase();
  const outAddr = String(outTokenAddr).toLowerCase();
  const whskAddr = WHSK.toLowerCase();
  const routerAddr = SWAP_ROUTER.toLowerCase();

  let spent = 0n;
  let received = 0n;
  let totalFeeWei = 0n;

  for (const r of receipts ?? []) {
    const gasUsed = r?.gasUsed ? BigInt(r.gasUsed) : 0n;
    const effPrice = r?.effectiveGasPrice ? BigInt(r.effectiveGasPrice) : 0n;
    const l1Fee = r?.l1Fee ? BigInt(r.l1Fee) : 0n;
    const feeFromReceipt = r?.feeWei ? BigInt(r.feeWei) : gasUsed * effPrice + l1Fee;
    totalFeeWei += feeFromReceipt;

    for (const log of r?.logs ?? []) {
      const topics = Array.isArray(log?.topics) ? log.topics : [];
      const topic0 = String(topics[0] ?? "").toLowerCase();
      const token = String(log.address ?? "").toLowerCase();
      // Native HSK never shows as a Transfer: the router wraps what the orb sent (Deposit) and unwraps what
      // it pays out (Withdrawal), and those are the amounts that moved.
      const wethEvent = topic0 === WETH_WITHDRAWAL_TOPIC || topic0 === WETH_DEPOSIT_TOPIC;
      if (wethEvent && token === whskAddr && topics.length >= 2 && `0x${String(topics[1]).slice(-40)}`.toLowerCase() === routerAddr) {
        const wad = BigInt(log.data && log.data !== "0x" ? log.data : "0x0");
        if (topic0 === WETH_WITHDRAWAL_TOPIC && outAddr === ZERO_ADDRESS) received += wad;
        else if (topic0 === WETH_DEPOSIT_TOPIC && inAddr === ZERO_ADDRESS) spent += wad;
        continue;
      }
      if (topic0 !== ERC20_TRANSFER_TOPIC || topics.length < 3) continue;
      const from = `0x${String(topics[1]).slice(-40)}`.toLowerCase();
      const to = `0x${String(topics[2]).slice(-40)}`.toLowerCase();
      const value = BigInt(log.data && log.data !== "0x" ? log.data : "0x0");
      if (from === acct && to !== acct && token === inAddr) spent += value;
      else if (to === acct && from !== acct && token === outAddr) received += value;
    }
  }

  // A fill is what the receipt shows moved, never a limit: with nothing read, there is no fill to book.
  if (spent === 0n || received === 0n) {
    throw new Error(`the receipt shows no ${spent === 0n ? "spend" : "receipt"} for this swap`);
  }

  // Base asset is outAsset on a buy, inAsset on a sell.
  const baseAmount = side === "buy" ? received : spent;
  const baseAssetId = side === "buy" ? outAssetId : inAssetId;
  const baseDecimals = side === "buy" ? outDecimals : inDecimals;
  const quoteAmount = side === "buy" ? spent : received;
  const quoteDecimals = side === "buy" ? inDecimals : outDecimals;

  // price = (quoteAmount / 10^quoteDecimals) / (baseAmount / 10^baseDecimals)
  const priceNum = quoteAmount * 10n ** BigInt(baseDecimals);
  const priceDen = baseAmount * 10n ** BigInt(quoteDecimals);
  const price = formatRatioDecimal(priceNum, priceDen, 8);

  const moved = [
    { amount: (-spent).toString(), asset: inAssetId, decimals: inDecimals },
    { amount: received.toString(), asset: outAssetId, decimals: outDecimals },
  ];

  return {
    filled: { amount: baseAmount.toString(), asset: baseAssetId, decimals: baseDecimals },
    price,
    ...(totalFeeWei > 0n ? { fee: { amount: totalFeeWei.toString(), asset: feeAssetId, decimals: 18 } } : {}),
    moved,
  };
}
