/**
 * Finds releases in the threads folder at boot, names each by its content hash, and admits it: installed if shipped and clean, waiting for you if not.
 *
 * Owns:    thread_registry
 * Offers:  discoverReleases
 * Asks:    —
 * Today:   host-old/src/threads/releases.ts
 * Was:     services/system/threads/thread-discovery-service.ts
 * Was:     services/system/threads/thread-initializer.ts
 * Was:     infrastructure/cron/system/thread-discovery.ts
 * Spec:    docs/reference/threads/trust.mdx
 * Status:  built, moving
 */
export {};
