/**
 * A template version fitted to a sector: fitting, awaiting your approval, deployed, wound down. Each value comes from the template, then the scout (when on), then you, and is shown with its source. A mission keeps the version it opened with.
 *
 * Owns:    deployments, the deployment machine, deployment_bindings
 * Offers:  —
 * Asks:    —
 * Today:   host-old/src/reflex/commands.ts
 * Today:   host-old/src/reflex/winding.ts
 * Today:   host-old/src/composer/store.ts (a composer deployment's save, written at each commit)
 * Today:   host-old/src/composer/convert.ts (an old deployment's one venue lane, backfilled when it converts)
 * Today:   host-old/src/tradespace/orbs.ts (stopping the lanes on an orb that stops or is archived)
 * Was:     services/strategy/compile-service.ts (deploy, undeploy)
 * Was:     services/trading/mission-population.ts
 * Was:     services/strategy/compile-service.ts (fill-ins: what you didn't say, chosen and listed for your approval)
 * Spec:    docs/concepts/strategies.mdx#deploying
 * Spec:    docs/concepts/strategies.mdx#a-trade-you-ask-for (a one-trade deployment winds down when its mission closes)
 * Status:  part built: values from you and the template, approval pinned to values_hash; pause and undeploy (4.1a); the scout's fitting to build (7.2)
 */
export {};
