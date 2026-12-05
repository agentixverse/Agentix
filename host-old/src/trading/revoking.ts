// Revoking trust in a release (docs/reference/laws/kill-switch.mdx#revoking-trust). Nothing new opens
// through it, it stays up only to close, and it is done when nothing is open on any orb it's on.
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { isOneOf, rows } from "@agentix/kernel";
import { RELEASE_REVOCABLE } from "../lifecycle/machines";
import { beginRevoking, byHash, endRevoking, stillRevoking, type Release } from "../threads/releases";
import { Refusal } from "../tradespace/errors";
import { deploymentsReading } from "../reflex/commands";
import { windDown } from "../reflex/winding";
import { nothingOpen, releaseLeaves, requireNothingOpen } from "../tradespace/orbs";
import type { By } from "./journal";
import { liftKill, raiseKill, standingKills } from "./kills";
import { forgetPriceSource } from "./valuation";

const USER: By = { kind: "user" };
const HOST: By = { kind: "host" };

const Attachment = z.object({ id: z.number(), orb_id: z.number(), sector_id: z.number(), name: z.string(), role: z.string() });
const attachments = (db: Database, hash: string) =>
  rows(
    Attachment,
    db
      .query(
        `SELECT i.id, o.id AS orb_id, o.sector_id, i.thread AS name, 'network' AS role
         FROM instances i JOIN orbs o ON o.instance_id = i.id
         WHERE i.release_hash = ? AND i.state = 'attached' AND o.state != 'archived'`,
      )
      .all(hash),
  );

/** Final. A second call can only move `reduce` up to `flatten`. */
export function revokeRelease(db: Database, hash: string, o: { flatten?: true | undefined }) {
  db.transaction(() => {
    const r = byHash(db, hash);
    if (!r) throw new Refusal(404, `no release ${hash}`);
    if (r.state === "revoked") return;
    if (!isOneOf(RELEASE_REVOCABLE, r.state)) throw new Refusal(409, `release ${hash.slice(0, 12)} is ${r.state}, so it has no trust to revoke`);
    if (r.state === "installed") forgetPriceSource(db, r.name);
    if (r.state !== "revoking") beginRevoking(db, r);
    // A strategy can't read what you stopped trusting, so it winds down, keeping what it holds.
    for (const id of deploymentsReading(db, r.manifest)) windDown(db, id, "reduce", `you revoked ${r.name}, which it reads`, USER);
    for (const sectorId of new Set(attachments(db, hash).map((a) => a.sector_id))) {
      const scope = { kind: "release" as const, hash };
      const why = `you revoked your trust in ${r.name} ${r.version}`;
      raiseKill(db, sectorId, { reason: "trust_revoked", scope, level: o.flatten ? "flatten" : "reduce", ...(o.flatten ? { detail: "flatten" } : {}), why }, USER);
    }
  }).immediate();
}

function end(db: Database, r: Release) {
  for (const { id: sectorId } of rows(z.object({ id: z.number() }), db.query("SELECT id FROM sectors").all())) {
    for (const k of standingKills(db, sectorId)) {
      if (k.reason === "trust_revoked" && k.scope.kind === "release" && k.scope.hash === r.hash) liftKill(db, sectorId, k.id, "nothing is left on it", HOST, "conditionMet");
    }
  }
  endRevoking(db, r);
}

/** Leaves every orb with nothing open. Says which workers to stop, since a transaction can't wait for them. */
export function finishRevoking(db: Database) {
  const left: { orbId: number }[] = [];
  const ended: string[] = [];
  for (const r of stillRevoking(db)) {
    db.transaction(() => {
      const on = attachments(db, r.hash);
      const free = on.filter((a) => nothingOpen(db, a.orb_id));
      for (const a of free) {
        // An orb archived with its network thread has nothing left to run.
        releaseLeaves(db, a.orb_id);
        left.push({ orbId: a.orb_id });
      }
      if (free.length === on.length) {
        end(db, r);
        ended.push(r.hash);
      }
    }).immediate();
  }
  return { left, ended };
}

/**
 * What a revoking release is still waiting on (9.3 Q5): each attached orb
 * `requireNothingOpen` rejects, with that refusal's message. An empty list
 * means it can finish — state-machine.mdx:388, `revoking --> revoked: nothing
 * is open on any orb running it`.
 */
export function waitingOn(db: Database, hash: string): { orb_id: number; message: string }[] {
  const out: { orb_id: number; message: string }[] = [];
  for (const a of attachments(db, hash)) {
    try {
      requireNothingOpen(db, a.orb_id);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      out.push({ orb_id: a.orb_id, message: e.message });
    }
  }
  return out;
}

