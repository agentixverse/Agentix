import {
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  generateKeyPairSigner,
  getSignatureFromTransaction,
  lamports,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import {
  getAssertAccountInfoInstruction,
  IntegerOperator,
  LIGHTHOUSE_PROGRAM_ADDRESS,
} from "lighthouse-sdk";

const RPC_URL = "http://127.0.0.1:8899";
const WS_URL = "ws://127.0.0.1:8900";
const SYSTEM_PROGRAM = address("11111111111111111111111111111111");

function buildSystemTransferIx(from: string, to: string, amountLamports: bigint) {
  const data = new Uint8Array(12);
  const view = new DataView(data.buffer);
  view.setUint32(0, 2, true); // SystemInstruction::Transfer = 2
  view.setBigUint64(4, amountLamports, true);
  return {
    programAddress: SYSTEM_PROGRAM,
    accounts: [
      { address: address(from), role: 3 as const }, // WRITABLE_SIGNER
      { address: address(to), role: 1 as const }, // WRITABLE
    ],
    data,
  };
}

async function main() {
  const rpc = createSolanaRpc(RPC_URL);
  const rpcSubscriptions = createSolanaRpcSubscriptions(WS_URL);
  const sendAndConfirm = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions });

  const payer = await generateKeyPairSigner();
  const receiver = await generateKeyPairSigner();

  console.log("Lighthouse program:", LIGHTHOUSE_PROGRAM_ADDRESS);
  console.log("Payer:", payer.address);
  console.log("Receiver:", receiver.address);

  // Airdrop 2 SOL to payer
  const airdropSig = await rpc.requestAirdrop(payer.address, lamports(2_000_000_000n)).send();
  for (let i = 0; i < 30; i++) {
    const bal = await rpc.getBalance(payer.address).send();
    if (bal.value >= 2_000_000_000n) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  console.log("Airdrop confirmed:", airdropSig);

  const beforeBal = (await rpc.getBalance(receiver.address).send()).value;
  console.log("Receiver balance before:", beforeBal.toString());

  // 1) FAILING ASSERTION: transfer 2_000_000 lamports, assert receiver lamports >= 2_500_000
  const { value: bh1 } = await rpc.getLatestBlockhash().send();
  const failTxMsg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh1, m),
    (m) =>
      appendTransactionMessageInstructions(
        [
          buildSystemTransferIx(payer.address, receiver.address, 2_000_000n),
          getAssertAccountInfoInstruction({
            targetAccount: receiver.address,
            logLevel: 1,
            assertion: {
              __kind: "Lamports",
              value: beforeBal + 2_500_000n,
              operator: IntegerOperator.GreaterThanOrEqual,
            },
          }),
        ],
        m,
      ),
  );
  const failSigned = await signTransactionMessageWithSigners(failTxMsg);
  let failCaught = false;
  try {
    await sendAndConfirm(failSigned, { commitment: "confirmed" });
  } catch (err) {
    failCaught = true;
    console.log("Failing assertion reverted as expected:", err instanceof Error ? err.message : String(err));
  }
  if (!failCaught) throw new Error("Expected failing assertion to revert!");

  const afterFailBal = (await rpc.getBalance(receiver.address).send()).value;
  console.log("Receiver balance after reverted tx (must still be 0):", afterFailBal.toString());
  if (afterFailBal !== 0n) throw new Error(`Expected 0 after revert, got ${afterFailBal}`);

  // 2) PASSING ASSERTION: transfer 2_000_000 lamports, assert receiver lamports >= 2_000_000
  const { value: bh2 } = await rpc.getLatestBlockhash().send();
  const passTxMsg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh2, m),
    (m) =>
      appendTransactionMessageInstructions(
        [
          buildSystemTransferIx(payer.address, receiver.address, 2_000_000n),
          getAssertAccountInfoInstruction({
            targetAccount: receiver.address,
            logLevel: 1,
            assertion: {
              __kind: "Lamports",
              value: beforeBal + 2_000_000n,
              operator: IntegerOperator.GreaterThanOrEqual,
            },
          }),
        ],
        m,
      ),
  );
  const passSigned = await signTransactionMessageWithSigners(passTxMsg);
  await sendAndConfirm(passSigned, { commitment: "confirmed" });
  const passSig = getSignatureFromTransaction(passSigned);
  const afterPassBal = (await rpc.getBalance(receiver.address).send()).value;
  console.log("Passing assertion confirmed:", passSig);
  console.log("Receiver balance after passing tx (must be 2000000):", afterPassBal.toString());
  if (afterPassBal !== 2_000_000n) throw new Error(`Expected 2000000, got ${afterPassBal}`);
  console.log("SPIKE 1 PROOF: PASS");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
