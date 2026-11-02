/**
 * Credentials a thread needs, such as an API key or login cookies: encrypted at rest, usable by its thread, never readable back out.
 *
 * Owns:    the secret store
 * Offers:  —
 * Asks:    —
 * Spec:    docs/threads/spec.mdx#what-the-host-gives-a-thread
 * Spec:    context/architecture/design-review.md (2.7: secrets)
 * Status:  to build (3.2)
 * Note:    one encrypted file in the data folder, whose single key lives in the OS keychain: one keychain entry per machine, one code path for the rest
 */
export {};
