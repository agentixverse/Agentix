// Delete strategy: `DELETE /templates/:id` soft-deletes a template (0055-template-deleted-at) so it leaves
// the catalog while its versions, deployments, and missions stay readable. Refused while a deployment runs.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate } from "../../src/infrastructure/database";
import { deleteTemplateFile, listTemplateFiles } from "../../src/reflex/commands";
import { createSector } from "../../src/tradespace/sectors";

function world() {
  const db = new Database(":memory:");
  migrate(db);
  const { sector } = createSector(db, { command_id: "s1", name: "S", mode: "paper" });
  db.query("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't1', 'h1', 'Doomed', 1)").run();
  db.query("INSERT INTO template_versions (id, template_id, hash, created_at, file) VALUES (1, 1, 'v1', 1, ?)").run(
    JSON.stringify({ agentix: 2, name: "Doomed" }),
  );
  db.query("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (2, 't2', 'h2', 'Keeper', 2)").run();
  db.query("INSERT INTO template_versions (id, template_id, hash, created_at, file) VALUES (2, 2, 'v2', 2, ?)").run(
    JSON.stringify({ agentix: 2, name: "Keeper" }),
  );
  const deploy = (state: string) =>
    db
      .query(
        "INSERT INTO deployments (sector_id, version_id, state, command_id, command_hash, created_at) VALUES (?, 1, ?, ?, 'dh', 3) RETURNING id",
      )
      .get(sector.id, state, `d-${state}-${Math.random()}`) as { id: number };
  return { db, deploy };
}

const names = (db: Database) => listTemplateFiles(db).map((t) => t.name);

describe("deleteTemplateFile", () => {
  test("0055 adds templates.deleted_at", () => {
    const { db } = world();
    const cols = (db.query("PRAGMA table_info(templates)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain("deleted_at");
  });

  test("soft-deletes, hides it from the catalog, keeps its versions, and is idempotent", () => {
    const { db } = world();
    expect(names(db)).toEqual(expect.arrayContaining(["Doomed", "Keeper"]));

    const first = deleteTemplateFile(db, 1);
    expect(first.deleted).toBe(true);
    expect(typeof first.deleted_at).toBe("number");
    expect(names(db)).not.toContain("Doomed");
    expect(names(db)).toContain("Keeper");
    expect(db.query("SELECT COUNT(*) AS n FROM template_versions WHERE template_id = 1").get()).toEqual({ n: 1 });

    const again = deleteTemplateFile(db, 1);
    expect(again.deleted_at).toBe(first.deleted_at);
  });

  test("refuses with 409 while a non-stopped deployment runs, then succeeds once it is stopped", () => {
    const { db, deploy } = world();
    const d = deploy("deployed");
    expect(() => deleteTemplateFile(db, 1)).toThrow(new RegExp(`undeploy deployment #${d.id}`));
    try {
      deleteTemplateFile(db, 1);
    } catch (err) {
      expect((err as { status?: number }).status).toBe(409);
    }
    expect(names(db)).toContain("Doomed");

    db.query("UPDATE deployments SET state = 'stopped' WHERE id = ?").run(d.id);
    expect(deleteTemplateFile(db, 1).deleted).toBe(true);
    expect(db.query("SELECT state FROM deployments WHERE id = ?").get(d.id)).toEqual({ state: "stopped" });
  });

  test("refuses with 404 for an unknown template", () => {
    const { db } = world();
    expect(() => deleteTemplateFile(db, 999)).toThrow(/no template 999/);
  });
});
