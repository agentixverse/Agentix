/**
 * You decide: trust, decline, revoke. A pin only moves forward; a new release asking for more waits for you.
 *
 * Owns:    the release machine
 * Offers:  trustRelease, declineRelease, revokeRelease
 * Asks:    —
 * Today:   host-old/src/threads/releases.ts
 * Was:     services/system/threads/registry-adoption.ts
 * Was:     services/system/threads/resolve-registry-row.ts
 * Spec:    docs/reference/laws/kill-switch.mdx#revoking-trust
 * Status:  trust and decline built; revoke to build
 */
export {};
