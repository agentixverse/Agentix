/**
 * Unified refusal types for Agentix (packages/kernel).
 *
 * - `Refusal`: domain/API refusal carrying an HTTP status code and reason.
 * - `Refused`: Door/trading refusal carrying the check step (`scope`, `kill`, `policy`, `kind`, `instrument`, `position`, `price`, `venue`) and reason.
 */
export class Refusal extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "Refusal";
  }
}

export class Refused extends Error {
  constructor(readonly step: string, message: string) {
    super(message);
    this.name = "Refused";
  }
}
