/**
 * Following up: ask about every unknown and resting action, keep closing what is closing, carry out standing orders (a flatten kill), and resolve what a crash left at boot.
 *
 * Asks:    send.ts, kill-switch (may I?), sandbox threads/act
 * Today:   sweep(), recover() and driveClosing() in host/src/trading/trading.ts
 * Status:  built, moving
 * Note:    runs on a schedule and on events (a cancel landing asks about its stop at once), not on a 5-second timer
 */
export {};
