/**
 * A block's code stored under its hash and run in workerd with its input frozen. Only true or false counts; a crash, a timeout or anything else is unknown.
 *
 * Owns:    —
 * Offers:  storeBlock, blockRunner, Evaluate, Outcome
 * Asks:    —
 * Today:   host-old/src/reflex/replay.ts (blocks now live in composer files)
 * Was:     services/strategy/invariant-evaluator.ts
 * Spec:    docs/concepts/strategies.mdx#a-block
 * Status:  built, moving
 */
export {};
