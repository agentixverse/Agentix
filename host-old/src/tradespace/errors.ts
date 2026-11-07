/** A refusal the caller can act on. Nothing was written. */
export class Refusal extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 503,
    message: string,
    /** What the caller needs to answer it, such as the choices it has. */
    readonly details?: Readonly<Record<string, unknown>>
  ) {
    super(message);
  }
}
