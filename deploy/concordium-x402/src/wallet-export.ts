function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseWalletExport(rawJson: string): { address: string; signKey: string } {
  const parsed: unknown = JSON.parse(rawJson);
  if (!isRecord(parsed)) {
    throw new Error("Wallet export must be a JSON object");
  }
  const value = isRecord(parsed.value) ? parsed.value : parsed;
  const address = typeof value.address === "string" ? value.address : "";
  let signKey = "";
  if (isRecord(value.accountKeys) && isRecord(value.accountKeys.keys)) {
    const cred0 = value.accountKeys.keys["0"];
    if (isRecord(cred0) && isRecord(cred0.keys)) {
      const key0 = cred0.keys["0"];
      if (isRecord(key0) && typeof key0.signKey === "string") {
        signKey = key0.signKey;
      }
    }
  }
  if (!address || !signKey) {
    throw new Error("Could not extract address and signKey from Concordium wallet export");
  }
  return { address, signKey };
}
