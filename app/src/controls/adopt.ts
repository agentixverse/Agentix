/** Positive integer atom validation for the foreign-position adopt input (Master 9.2f review). */
export const isPositiveAtoms = (raw: string): boolean => /^[1-9]\d*$/.test(raw);

export function adoptPreviewText(
  amountText: string,
  decimals: number,
  baseAsset: string,
  pair: readonly string[],
  orbId: number,
  fmtMoney: (digits: string, dec: number) => string,
): { valid: boolean; text: string } {
  const valid = isPositiveAtoms(amountText);
  if (amountText && !valid) {
    return { valid: false, text: "enter a positive whole number of atoms (digits only, > 0)" };
  }
  return {
    valid,
    text: `takes in ${valid ? `${fmtMoney(amountText, decimals)} ${baseAsset}` : baseAsset} on ${pair.join(" / ")} as a live mission on orb #${orbId}`,
  };
}
