/** A refusal the caller can act on. Nothing was written. */
export class Refusal extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 503,
    message: string
  ) {
    super(message);
  }
}
