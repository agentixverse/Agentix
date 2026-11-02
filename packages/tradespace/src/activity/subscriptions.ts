/**
 * The journal as a durable log with a live tail. After each commit, readers waiting on matching entries hear at once. Each reader keeps its cursor in the database and catches up from it at boot, so nothing is missed and nothing is heard twice.
 *
 * Offers:  subscribe(name, from_seq, filter), with the cursor stored per reader
 * Today:   managers poll the journal every second; surveillance runs on a timer; the app has no stream; kills are recomputed
 * Status:  to build
 * Note:    one mechanism for managers, surveillance, notices, the kill switch's projection and the app's stream
 */
export {};
