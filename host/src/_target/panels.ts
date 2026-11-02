/**
 * Thread panels: serves each release's ui files from the release store under a locked-down security policy, and carries the bridge between a panel and the host. A panel can read its own thread through the gateway, subscribe, ask the door and save its own state.
 *
 * Asks:    sandbox releases and reads, tradespace commands
 * Spec:    docs/threads/ui.mdx, docs/project/thread-ui-plan.mdx
 * Status:  to build (thread UI, U0 to U5)
 * Gap:     found by the journey walk: the spec had panels, but nothing in the structure served them
 */
export {};
