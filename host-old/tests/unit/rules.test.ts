// The rules in packages/README.md, checked on the code wherever it sits: host-old, packages/ and
// host/. Who owns a table is read from the write-ups' Owns lines, so there is no second list to
// drift. Build plan 0.3 is the first rule.
import { Glob } from "bun";
import ts from "typescript";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../../..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
const scan = (...patterns: string[]) => patterns.flatMap((p) => [...new Glob(p).scanSync({ cwd: ROOT })]).sort();

const code = scan("host-old/src/**/*.ts", "host-old/src/threads/kit/**/*.js", "packages/*/src/**/*.ts", "host/src/**/*.ts");
const layout = scan("packages/*/src/**/*.ts", "host/src/**/*.ts");
// The schema's steps create every table, and run before anything else; they write nothing else.
const schema = code.filter((f) => /CREATE TABLE/.test(read(f)));
const tables = new Set<string>();
for (const f of schema) {
  for (const m of read(f).matchAll(/(CREATE|DROP) TABLE (?:IF NOT EXISTS |IF EXISTS )?(\w+)/g)) {
    if (m[1] === "CREATE") tables.add(m[2]!);
    else tables.delete(m[2]!);
  }
}
// The one function that moves a stored state writes the table its caller names; the callers are checked.
const MOVER = /^(host-old\/src\/lifecycle\/machine|packages\/kernel\/src\/machine)\.ts$/;

const field = (text: string, name: string) => [...text.matchAll(new RegExp(`^ \\* ${name}:\\s+(.*)$`, "gm"))].map((m) => m[1]!);

/** table → the file that owns it, and the files in host-old its write-up says hold its code today. */
const owners = new Map<string, { file: string; today: Set<string> }[]>();
for (const file of layout) {
  const text = read(file);
  const today = new Set(field(text, "Today").flatMap((l) => l.match(/host-old\/src\/[\w/.-]+\.ts/g) ?? []));
  for (const name of field(text, "Owns").flatMap((l) => l.split(/,\s*/))) {
    if (tables.has(name)) owners.set(name, [...(owners.get(name) ?? []), { file, today }]);
  }
}

function writes(text: string): string[] {
  const sql = [...text.matchAll(/\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+(\$\{|\w+)/g)].map((m) => m[1]!);
  const moved = [...text.matchAll(/\bmove\(\s*\w+\s*,\s*\w+\s*,\s*["'`](\w+)["'`]/g)].map((m) => m[1]!);
  return [...sql, ...moved].filter((t) => t === "${" || tables.has(t));
}

// Goes with the build plan, when that is deleted: nothing is owed by then.
describe("the ledger", () => {
  test("every REST route says what it still owes", () => {
    const routes = [...read("host-old/src/api/server.ts").matchAll(/^\s*"((?:GET|POST|PUT|PATCH|DELETE) \/[^"]*)"/gm)].map((m) => m[1]!);
    expect(routes.length).toBeGreaterThan(50);
    const plan = readFileSync(join(ROOT, "context/build-plan.md"), "utf8");
    const ledger = plan.slice(plan.indexOf("## Every feature, and what it still owes"), plan.indexOf("## Still open, and not tied to one feature"));
    expect(routes.filter((r) => !ledger.includes(`\`${r}\``))).toEqual([]);
  });
});

describe("one owner per table", () => {
  test("every table has exactly one owner", () => {
    const wrong = [...tables].filter((t) => owners.get(t)?.length !== 1).map((t) => `${t}: ${owners.get(t)?.map((o) => o.file).join(", ") ?? "no owner"}`);
    expect(wrong).toEqual([]);
  });

  test("only its owner writes a table", () => {
    const wrong: string[] = [];
    for (const file of code) {
      if (schema.includes(file) || MOVER.test(file)) continue;
      for (const table of new Set(writes(read(file)))) {
        if (table === "${") {
          wrong.push(`${file} writes a table it names at run time`);
          continue;
        }
        const owner = owners.get(table)?.[0];
        if (owner && owner.file !== file && !owner.today.has(file)) wrong.push(`${file} writes ${table}, which ${owner.file} owns`);
      }
    }
    expect(wrong).toEqual([]);
  });
});

const imports = (text: string) => [...text.matchAll(/^\s*(?:import|export)\b[^"']*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]!);

describe("packages", () => {
  test("never import each other's code: only kernel sits under them", () => {
    const wrong: string[] = [];
    for (const file of scan("packages/*/src/**/*.ts")) {
      const own = file.split("/")[1];
      for (const spec of imports(read(file))) {
        const other = /^@agentix\/([\w-]+)/.exec(spec)?.[1];
        if (other && other !== own && other !== "kernel") wrong.push(`${file} imports ${spec}`);
        if (spec.startsWith(".") && !join(file, "..", spec).startsWith(`packages/${own}/`)) wrong.push(`${file} reaches out with ${spec}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test("are imported through index.ts only", () => {
    const wrong = scan("host-old/src/**/*.ts", "host-old/tests/**/*.ts", "packages/*/src/**/*.ts", "packages/*/tests/**/*.ts", "host/src/**/*.ts")
      .flatMap((file) => imports(read(file)).filter((s) => /^@agentix\/[\w-]+\//.test(s) || /packages\//.test(s)).map((s) => `${file} imports ${s}`));
    expect(wrong).toEqual([]);
  });
});

// Build plan 0.4 and rule 4 of how each step is done: a set of states is named once, beside its
// machine, and used by that name everywhere else. Spelled out twice, the copies drift: one place
// adds `resting` and another doesn't. Casts can only go down.
import * as machines from "../../src/lifecycle/machines";

const stateNames = new Set(Object.values(machines).flatMap((m) => (m && typeof m === "object" && "states" in m ? [...(m as { states: readonly string[] }).states] : [])));
const MACHINES = /^host-old\/src\/lifecycle\/machines\.ts$/;
// Frozen at the count on 2026-11-22 (the manager's ruling): it may only go down. Taking it back to 133 (build
// plan 0.4) is build plan 10.1d's "The type casts" item. Every later step lowers it, never raises it.
const CASTS_AT_MOST = 347;

function spelledOut(text: string): string[] {
  const found: string[] = [];
  // SQL: state IN ('a', 'b')
  for (const m of text.matchAll(/\bstate\s+IN\s*\(\s*'[a-z_]+'(?:\s*,\s*'[a-z_]+')+\s*\)/g)) found.push(m[0]);
  // a.state === "a" || a.state === "b", and the !== / && form
  for (const m of text.matchAll(/([\w.]*state)\s*(===|!==)\s*"([a-z_]+)"\s*(\|\||&&)\s*\1\s*\2\s*"([a-z_]+)"/g)) {
    if (stateNames.has(m[3]!) && stateNames.has(m[5]!)) found.push(m[0]);
  }
  // ["a", "b", …] where every word is a state
  for (const m of text.matchAll(/\[\s*"[a-z_]+"(?:\s*,\s*"[a-z_]+")+\s*\]/g)) {
    const words = [...m[0].matchAll(/"([a-z_]+)"/g)].map((w) => w[1]!);
    if (words.every((w) => stateNames.has(w))) found.push(m[0]);
  }
  return found;
}
// Counted in code only: strings and comments are blanked first, so "counts as spent" in prose isn't a cast.
const codeOnly = (text: string) =>
  text
    .replace(/`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""')
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
// An alias in an import or a re-export, `import { A as B }`, renames and casts nothing.
const renames = /^\s*(import|export)\b[^;]*\bfrom\s+["'][^"']*["'];?\s*$/gm;
const casts = (text: string) => [...codeOnly(text).replace(renames, "").matchAll(/\bas (?!const\b)[A-Za-z_{([]/g)].length;

describe("the ratchet", () => {
  test("no set of states is spelled out outside its machine's file", () => {
    const wrong = code.filter((f) => !schema.includes(f) && !MACHINES.test(f)).flatMap((f) => spelledOut(read(f)).map((s) => `${f}: ${s}`));
    expect(wrong).toEqual([]);
  });

  // A trade is its mode's JSON, and only the mode reads inside it (build plan M2b). Each file here says
  // why it still names a side, and the step that takes it off this list. The scan covers the kit's
  // JavaScript too (the paper venue and the test engine's fill arithmetic), which names no side either.
  const NAMES_A_SIDE: Record<string, string> = {};
  test("nothing outside a mode names a side, and the list of files that still do never grows", () => {
    const naming = code.filter((f) => !f.includes("/src/modes/") && /"(buy|sell)"/.test(read(f)));
    expect(naming).toEqual(Object.keys(NAMES_A_SIDE).filter((f) => naming.includes(f)));
    expect(naming.length).toBeLessThanOrEqual(Object.keys(NAMES_A_SIDE).length);
  });

  test("casts never rise", () => {
    const n = code.reduce((sum, f) => sum + casts(read(f)), 0);
    expect(n).toBeLessThanOrEqual(CASTS_AT_MOST);
  });
});

/**
 * Each `evaluate(...)` call that isn't the composer's threshold call: the callee must be `deps.evaluate` (the
 * EvaluateThreshold the host is wired with, composer/wasm.ts), and its first argument an object literal whose
 * effective `kind` is "threshold": the last `kind` written, with no spread after it that could override it.
 */
function notAThreshold(file: string, text: string): string[] {
  const wrong: string[] = [];
  const effectiveKind = (arg: ts.Expression | undefined): string | null => {
    if (!arg || !ts.isObjectLiteralExpression(arg)) return null;
    let kind: string | null = null;
    for (const p of arg.properties) {
      if (ts.isSpreadAssignment(p)) kind = null; // a spread may set kind: unknown from here on
      else if (ts.isPropertyAssignment(p) && p.name.getText() === "kind") kind = ts.isStringLiteral(p.initializer) ? p.initializer.text : null;
    }
    return kind;
  };
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const callee = ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : ts.isIdentifier(n.expression) ? n.expression.text : null;
      if (callee === "evaluate") {
        const bound = n.expression.getText() === "deps.evaluate";
        if (!bound || effectiveKind(n.arguments[0]) !== "threshold") wrong.push(`${file}: ${n.getText().slice(0, 60)}`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return wrong;
}

describe("the ten faults of 2026-11-07 (build plan 6.8c)", () => {
  test("the live-CEL guard reads calls, not text: a string or a comment hides none and fakes none", () => {
    expect(notAThreshold("x.ts", 'if (url.startsWith("https://")) evaluate(strategy);')).toEqual(["x.ts: evaluate(strategy)"]);
    expect(notAThreshold("x.ts", '// evaluate(strategy)\nconst s = "evaluate(strategy)";')).toEqual([]);
    expect(notAThreshold("x.ts", 'await deps.evaluate({ kind: "threshold", code }, { vars });')).toEqual([]);
    expect(notAThreshold("x.ts", 'deps.evaluate({ kind: "probe", code });')).toEqual(['x.ts: deps.evaluate({ kind: "probe", code })']);
    // An evaluator that isn't the composer's threshold call, and a spread that overrides the kind, are both caught.
    expect(notAThreshold("x.ts", 'strategyEngine.evaluate({ kind: "threshold", code });')).toEqual(['x.ts: strategyEngine.evaluate({ kind: "threshold", code })']);
    expect(notAThreshold("x.ts", 'deps.evaluate({ kind: "threshold", ...block });')).toEqual(['x.ts: deps.evaluate({ kind: "threshold", ...block })']);
    expect(notAThreshold("x.ts", 'deps.evaluate({ ...block, kind: "threshold", code });')).toEqual([]);
  });

  // Fault 7: the reflex's boot scans every `signal` ever written (reflex/reflex.ts, `recover`). The composer has no
  // signal: a restart reads the deployment's save (runtime rule 8), so there is nothing to scan.
  test("fault 7: nothing on the composer's path writes or reads a signal", () => {
    const composer = scan("host-old/src/composer/**/*.ts");
    expect(composer.length).toBeGreaterThan(0);
    expect(composer.filter((f) => /type:\s*"signal"|type = 'signal'/.test(read(f)))).toEqual([]);
  });

  // Ended in 6.10a: the Go CEL is deleted, so no host code has an evaluator of its own, the door included. The host
  // runs no strategy logic (composer/overview.3); what it evaluates is policy: a threshold over the facts, on every bar
  // close and fill and at the door (concepts/policy.mdx), through the composer's one `threshold` call (decision 30).
  test("nothing on the live path evaluates CEL (composer/overview.3, build plan 6.8c)", () => {
    const files = scan("host-old/src/**/*.ts");
    expect(files.filter((f) => /\bcelEvaluate\b|\bcreateCel\b/.test(read(f)))).toEqual([]);
    // Every other evaluate( call hands the composer a threshold, and nothing else: read from the syntax tree, so a
    // string or a comment can't hide a call (or fake one).
    expect(files.flatMap((f) => notAThreshold(f, read(f)))).toEqual([]);
  });
});

describe("testing rules ratchets (context/workers/testing.md)", () => {
  test("testing rule 1: tests/unit/ starts no host and no workerd", () => {
    const forbidden = /\b(?:startTestHost|createHost|tradingWorld|spawnComposer|testThread)\s*\(|fixtures\/host\.ts/;
    const wrong = scan("host-old/tests/unit/**/*.test.ts").filter((f) => !f.endsWith("rules.test.ts") && forbidden.test(read(f)));
    expect(wrong).toEqual([]);
  });

  test("testing rule 4: no hard-coded non-zero AGENTIX_PORT in tests", () => {
    const wrong = scan("host-old/tests/**/*.test.ts").filter((f) => /AGENTIX_PORT["']?\s*[:=]\s*["']?[1-9]\d*/.test(read(f)));
    expect(wrong).toEqual([]);
  });

  test("testing rule 6: every frozen // proves: rule in coverage-map.json is still proved", () => {
    const map = JSON.parse(read("host-old/tests/coverage-map.json")) as { provesBefore: string[] };
    const found = new Set<string>();
    for (const f of scan("host-old/tests/**/*.test.ts")) {
      if (f.endsWith("coverage-map.test.ts")) continue;
      for (const m of read(f).matchAll(/\/\/ proves: ([^\n]+)/g)) {
        for (const r of m[1]!.split(",").map((s) => s.trim()).filter(Boolean)) found.add(r);
      }
    }
    expect(map.provesBefore.filter((r) => !found.has(r))).toEqual([]);
  });

  test("testing rule 3: Bun.sleep / setTimeout calls in tests never rise above ratchet", () => {
    const SLEEPS_AT_MOST = 119; // down from 129 before tests-rewrite; lowers as // clock-11.1a: lands
    let count = 0;
    for (const f of scan("host-old/tests/**/*.test.ts")) {
      for (const line of read(f).split("\n")) {
        if (line.includes("clock-11.1a:")) continue;
        count += [...line.matchAll(/\b(?:Bun\.sleep|setTimeout)\s*\(/g)].length;
      }
    }
    expect(count).toBeLessThanOrEqual(SLEEPS_AT_MOST);
  });
});
