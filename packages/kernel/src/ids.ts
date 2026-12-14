/**
 * Branded ids, so an orb id can't be passed where a mission id is wanted, and the id makers.
 *
 * Owns:    —
 * Offers:  newActionId (32 chars, a venue's client order id); OrbId, SectorId, MissionId, ActionId, DeploymentId to come
 * Asks:    —
 * Was:     types/threads.ts (RegistryRowId, ProviderSlug, AttachmentId)
 * Spec:    context/build-plan.md
 * Status:  part built: newActionId; the branded ids come module by module as casts are replaced (build plan 0.1)
 */
/** 32 characters, from an alphabet every venue accepts, so it can be the venue's own order id. */
export const newActionId = () => `act_${crypto.randomUUID().replaceAll("-", "").slice(0, 28)}`;
