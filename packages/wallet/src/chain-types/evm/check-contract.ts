import { encodeFunctionData } from "viem";
import type { Hex } from "../../provider";

export const NATIVE_TOKEN_ADDRESS: Hex =
  "0x0000000000000000000000000000000000000000";

export const AGENTIX_CHECK_ABI = [
  {
    type: "function",
    name: "snapshot",
    inputs: [{ name: "token", type: "address", internalType: "address" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "assertAllowanceZero",
    inputs: [
      { name: "token", type: "address", internalType: "address" },
      { name: "spender", type: "address", internalType: "address" },
    ],
    outputs: [],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "assertMinDelta",
    inputs: [
      { name: "token", type: "address", internalType: "address" },
      { name: "minDelta", type: "uint256", internalType: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "error",
    name: "SnapshotAlreadySet",
    inputs: [
      { name: "account", type: "address", internalType: "address" },
      { name: "token", type: "address", internalType: "address" },
    ],
  },
  {
    type: "error",
    name: "SnapshotNotSet",
    inputs: [
      { name: "account", type: "address", internalType: "address" },
      { name: "token", type: "address", internalType: "address" },
    ],
  },
  {
    type: "error",
    name: "AllowanceNotZero",
    inputs: [
      { name: "token", type: "address", internalType: "address" },
      { name: "spender", type: "address", internalType: "address" },
      { name: "allowance", type: "uint256", internalType: "uint256" },
    ],
  },
  {
    type: "error",
    name: "MinDeltaNotMet",
    inputs: [
      { name: "token", type: "address", internalType: "address" },
      { name: "beforeBalance", type: "uint256", internalType: "uint256" },
      { name: "afterBalance", type: "uint256", internalType: "uint256" },
      { name: "minDelta", type: "uint256", internalType: "uint256" },
    ],
  },
] as const;

export const AGENTIX_CHECK_BYTECODE: Hex =
  "0x6080604052348015600e575f5ffd5b5061045c8061001c5f395ff3fe608060405234801561000f575f5ffd5b506004361061003f575f3560e01c8063265121601461004357806344643f0d146100585780635ccbd33f1461006b575b5f5ffd5b61005661005136600461037e565b61007e565b005b610056610066366004610397565b6100e1565b6100566100793660046103c8565b610192565b5f5f61008a3384610249565b9092509050805c80156100c657604051630435b1e960e51b81523360048201526001600160a01b03851660248201526044015b60405180910390fd5b5f6100d133866102d2565b905080845d6001835d5050505050565b604051636eb1769f60e11b81523360048201526001600160a01b0382811660248301525f919084169063dd62ed3e90604401602060405180830381865afa15801561012e573d5f5f3e3d5ffd5b505050506040513d601f19601f8201168201806040525081019061015291906103f0565b9050801561018d57604051633180631160e01b81526001600160a01b03808516600483015283166024820152604481018290526064016100bd565b505050565b5f5f61019e3385610249565b9092509050805c825c5f8290036101d9576040516306c8790160e01b81523360048201526001600160a01b03871660248201526044016100bd565b5f835d5f845d5f6101ea33886102d2565b9050818110806102025750856102008383610407565b105b156102405760405163a969347560e01b81526001600160a01b03881660048201526024810183905260448101829052606481018790526084016100bd565b50505050505050565b5f5f83836040516020016102739291906001600160a01b0392831681529116602082015260400190565b60408051601f1981840301815282825280516020918201206001600160a01b0380891692850192909252908616918301919091526001606083015292506080016040516020818303038152906040528051906020012090509250929050565b5f6001600160a01b0382166102f257506001600160a01b0382163161035d565b6040516370a0823160e01b81526001600160a01b0384811660048301528316906370a0823190602401602060405180830381865afa158015610336573d5f5f3e3d5ffd5b505050506040513d601f19601f8201168201806040525081019061035a91906103f0565b90505b92915050565b80356001600160a01b0381168114610379575f5ffd5b919050565b5f6020828403121561038e575f5ffd5b61035a82610363565b5f5f604083850312156103a8575f5ffd5b6103b183610363565b91506103bf60208401610363565b90509250929050565b5f5f604083850312156103d9575f5ffd5b6103e283610363565b946020939093013593505050565b5f60208284031215610400575f5ffd5b5051919050565b8181038181111561035d57634e487b7160e01b5f52601160045260245ffdfea2646970667358221220307b33e96bc1df7e315f3d034d35be1f100ed3ee3812c93ad39511558e094fd464736f6c634300081c0033";

export function encodeSnapshotCall(token: Hex): Hex {
  return encodeFunctionData({
    abi: AGENTIX_CHECK_ABI,
    functionName: "snapshot",
    args: [token],
  });
}

export function encodeAssertAllowanceZeroCall(token: Hex, spender: Hex): Hex {
  return encodeFunctionData({
    abi: AGENTIX_CHECK_ABI,
    functionName: "assertAllowanceZero",
    args: [token, spender],
  });
}

export function encodeAssertMinDeltaCall(token: Hex, minDelta: bigint): Hex {
  return encodeFunctionData({
    abi: AGENTIX_CHECK_ABI,
    functionName: "assertMinDelta",
    args: [token, minDelta],
  });
}
