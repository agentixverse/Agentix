/**
 * Your rules, stored and cascaded tradespace → sector → orb; every change on the record.
 *
 * Owns:    the policy columns, policy.changed
 * Offers:  —
 * Asks:    —
 * Today:   setPolicy in host/src/api/server.ts: the API writing data
 * Spec:    —
 * Status:  to move
 * Gap:     transfers need your allowed destinations, with a cooling-off period for new ones; they live here, the door checks them and the wallet checks again
 */
export {};
