import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import {
  AGENTIX_CHECK_ABI,
  AGENTIX_CHECK_BYTECODE,
  NATIVE_TOKEN_ADDRESS,
  encodeAssertAllowanceZeroCall,
  encodeAssertMinDeltaCall,
  encodeSnapshotCall,
} from "../src/chain-types/evm/check-contract";

// Default Anvil account #0
const ANVIL_PK =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex;
const ANVIL_PORT = 18546;
const RPC_URL = `http://127.0.0.1:${ANVIL_PORT}`;

const BATCH_ABI = parseAbi([
  "function executeBatch((address to, uint256 value, bytes data)[] calls) payable",
]);

const ERC20_ABI = parseAbi([
  "constructor(bool _silentFailZeroApprove)",
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address account) view returns (uint256)",
]);

const SWAPPER_ABI = parseAbi([
  "function sendErc20(address token, uint256 amount)",
  "function sendNative(uint256 amount)",
]);

async function loadArtifactBytecode(relPath: string): Promise<Hex> {
  const json = await Bun.file(relPath).json();
  return json.bytecode.object as Hex;
}

describe("AgentixCheck on Anvil (Cancun EIP-1153)", () => {
  let anvil: ReturnType<typeof Bun.spawn>;
  let publicClient: ReturnType<typeof createPublicClient>;
  let walletClient: ReturnType<typeof createWalletClient>;
  let checkAddr: Address;
  let batchAccountAddr: Address;
  let normalTokenAddr: Address;
  let silentFailTokenAddr: Address;
  let swapperAddr: Address;

  beforeAll(async () => {
    anvil = Bun.spawn(
      [
        "/Users/kelvx/.foundry/bin/anvil",
        "--port",
        String(ANVIL_PORT),
        "--hardfork",
        "cancun",
        "--silent",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );

    const account = privateKeyToAccount(ANVIL_PK);
    publicClient = createPublicClient({
      chain: foundry,
      transport: http(RPC_URL),
    });
    walletClient = createWalletClient({
      account,
      chain: foundry,
      transport: http(RPC_URL),
    });

    for (let i = 0; i < 40; i++) {
      try {
        await publicClient.getChainId();
        break;
      } catch {
        await Bun.sleep(100);
      }
    }

    const deploy = async (abi: readonly unknown[], bytecode: Hex, args?: unknown[]) => {
      const hash = await walletClient.deployContract({
        abi: abi as any,
        bytecode,
        args: args as any,
        account,
        chain: foundry,
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (!receipt.contractAddress) throw new Error("Deployment failed");
      return receipt.contractAddress;
    };

    const batchBytecode = await loadArtifactBytecode(
      "out/TestHelpers.sol/TestBatchAccount.json",
    );
    const erc20Bytecode = await loadArtifactBytecode(
      "out/TestHelpers.sol/TestMockERC20.json",
    );
    const swapperBytecode = await loadArtifactBytecode(
      "out/TestHelpers.sol/TestMockSwapper.json",
    );

    checkAddr = await deploy(AGENTIX_CHECK_ABI, AGENTIX_CHECK_BYTECODE);
    batchAccountAddr = await deploy(BATCH_ABI, batchBytecode);
    normalTokenAddr = await deploy(ERC20_ABI, erc20Bytecode, [false]);
    silentFailTokenAddr = await deploy(ERC20_ABI, erc20Bytecode, [true]);
    swapperAddr = await deploy(SWAPPER_ABI, swapperBytecode);

    // Fund swapper with ERC-20 and native ETH
    const mintHash = await walletClient.writeContract({
      address: normalTokenAddr,
      abi: ERC20_ABI,
      functionName: "mint",
      args: [swapperAddr, 10_000n],
      account,
      chain: foundry,
    });
    await publicClient.waitForTransactionReceipt({ hash: mintHash });

    const fundHash = await walletClient.sendTransaction({
      to: swapperAddr,
      value: 5_000_000_000_000_000_000n,
      account,
      chain: foundry,
    });
    await publicClient.waitForTransactionReceipt({ hash: fundHash });
  });

  afterAll(() => {
    anvil?.kill();
  });

  async function runBatch(
    calls: Array<{ to: Address; value: bigint; data: Hex }>,
  ) {
    const account = privateKeyToAccount(ANVIL_PK);
    const hash = await walletClient.writeContract({
      address: batchAccountAddr,
      abi: BATCH_ABI,
      functionName: "executeBatch",
      args: [calls],
      account,
      chain: foundry,
    });
    return publicClient.waitForTransactionReceipt({ hash });
  }

  test("1. ERC-20 swap meeting minDelta passes; missing minDelta reverts entire atomic batch", async () => {
    // Pass case: swapper sends 500, minDelta = 500
    const passReceipt = await runBatch([
      { to: checkAddr, value: 0n, data: encodeSnapshotCall(normalTokenAddr) },
      {
        to: swapperAddr,
        value: 0n,
        data: encodeFunctionData({
          abi: SWAPPER_ABI,
          functionName: "sendErc20",
          args: [normalTokenAddr, 500n],
        }),
      },
      {
        to: checkAddr,
        value: 0n,
        data: encodeAssertMinDeltaCall(normalTokenAddr, 500n),
      },
    ]);
    expect(passReceipt.status).toBe("success");

    const balAfterPass = await publicClient.readContract({
      address: normalTokenAddr,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [batchAccountAddr],
    });
    expect(balAfterPass).toBe(500n);

    // Fail case: swapper sends 499, minDelta = 500 -> reverts entire batch
    await expect(
      runBatch([
        { to: checkAddr, value: 0n, data: encodeSnapshotCall(normalTokenAddr) },
        {
          to: swapperAddr,
          value: 0n,
          data: encodeFunctionData({
            abi: SWAPPER_ABI,
            functionName: "sendErc20",
            args: [normalTokenAddr, 499n],
          }),
        },
        {
          to: checkAddr,
          value: 0n,
          data: encodeAssertMinDeltaCall(normalTokenAddr, 500n),
        },
      ]),
    ).rejects.toThrow();

    // Balance must remain 500 (atomic revert)
    const balAfterFail = await publicClient.readContract({
      address: normalTokenAddr,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [batchAccountAddr],
    });
    expect(balAfterFail).toBe(500n);
  });

  test("2. Native coin (address(0)) inflow meeting minDelta passes; missing minDelta reverts", async () => {
    const passReceipt = await runBatch([
      {
        to: checkAddr,
        value: 0n,
        data: encodeSnapshotCall(NATIVE_TOKEN_ADDRESS),
      },
      {
        to: swapperAddr,
        value: 0n,
        data: encodeFunctionData({
          abi: SWAPPER_ABI,
          functionName: "sendNative",
          args: [1_000_000_000_000_000n],
        }),
      },
      {
        to: checkAddr,
        value: 0n,
        data: encodeAssertMinDeltaCall(
          NATIVE_TOKEN_ADDRESS,
          1_000_000_000_000_000n,
        ),
      },
    ]);
    expect(passReceipt.status).toBe("success");

    await expect(
      runBatch([
        {
          to: checkAddr,
          value: 0n,
          data: encodeSnapshotCall(NATIVE_TOKEN_ADDRESS),
        },
        {
          to: swapperAddr,
          value: 0n,
          data: encodeFunctionData({
            abi: SWAPPER_ABI,
            functionName: "sendNative",
            args: [999n],
          }),
        },
        {
          to: checkAddr,
          value: 0n,
          data: encodeAssertMinDeltaCall(NATIVE_TOKEN_ADDRESS, 1000n),
        },
      ]),
    ).rejects.toThrow();
  });

  test("3. Token whose approve(spender, 0) silently returns false fails at assertAllowanceZero", async () => {
    await expect(
      runBatch([
        {
          to: silentFailTokenAddr,
          value: 0n,
          data: encodeFunctionData({
            abi: ERC20_ABI,
            functionName: "approve",
            args: [swapperAddr, 100n],
          }),
        },
        // Silent fail: returns false without reverting, leaving allowance == 100
        {
          to: silentFailTokenAddr,
          value: 0n,
          data: encodeFunctionData({
            abi: ERC20_ABI,
            functionName: "approve",
            args: [swapperAddr, 0n],
          }),
        },
        {
          to: checkAddr,
          value: 0n,
          data: encodeAssertAllowanceZeroCall(silentFailTokenAddr, swapperAddr),
        },
      ]),
    ).rejects.toThrow();
  });

  test("4. Back-to-back calls in one tx don't collide, and double assertMinDelta reverts", async () => {
    // Two sequential snapshot -> swap -> assertMinDelta pairs in ONE tx (simulating ERC-4337 handleOps)
    const twoInOneReceipt = await runBatch([
      { to: checkAddr, value: 0n, data: encodeSnapshotCall(normalTokenAddr) },
      {
        to: swapperAddr,
        value: 0n,
        data: encodeFunctionData({
          abi: SWAPPER_ABI,
          functionName: "sendErc20",
          args: [normalTokenAddr, 100n],
        }),
      },
      {
        to: checkAddr,
        value: 0n,
        data: encodeAssertMinDeltaCall(normalTokenAddr, 100n),
      },
      // Second op in same tx — must succeed because first assertMinDelta cleared the slot!
      { to: checkAddr, value: 0n, data: encodeSnapshotCall(normalTokenAddr) },
      {
        to: swapperAddr,
        value: 0n,
        data: encodeFunctionData({
          abi: SWAPPER_ABI,
          functionName: "sendErc20",
          args: [normalTokenAddr, 200n],
        }),
      },
      {
        to: checkAddr,
        value: 0n,
        data: encodeAssertMinDeltaCall(normalTokenAddr, 200n),
      },
    ]);
    expect(twoInOneReceipt.status).toBe("success");

    // Calling assertMinDelta twice without a second snapshot MUST revert (single-use consumption)
    await expect(
      runBatch([
        { to: checkAddr, value: 0n, data: encodeSnapshotCall(normalTokenAddr) },
        {
          to: swapperAddr,
          value: 0n,
          data: encodeFunctionData({
            abi: SWAPPER_ABI,
            functionName: "sendErc20",
            args: [normalTokenAddr, 50n],
          }),
        },
        {
          to: checkAddr,
          value: 0n,
          data: encodeAssertMinDeltaCall(normalTokenAddr, 50n),
        },
        {
          to: checkAddr,
          value: 0n,
          data: encodeAssertMinDeltaCall(normalTokenAddr, 0n),
        },
      ]),
    ).rejects.toThrow();
  });
});
