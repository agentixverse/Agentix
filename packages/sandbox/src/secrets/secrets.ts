/**
 * Credentials a thread needs, such as an API key or login cookies: encrypted at rest, usable by its thread, never readable back out, never logged.
 *
 * Owns:    the secret store
 * Offers:  —
 * Asks:    —
 * Today:   new
 * Spec:    docs/threads/spec.mdx#what-the-host-gives-a-thread
 * Status:  to build (3.2)
 * Note:    one encrypted file in the data folder, whose single key lives in the OS keychain (design-review 2.7)
 */
export {};
