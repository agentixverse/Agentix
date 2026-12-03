// What a release shows and never runs (release.mdx "Fields", manifest display fields): its README, CHANGELOG and
// icon are read from its hash-checked files, a README's links don't make the scan flag it, and the display
// fields grant nothing. proves: threads/release.1
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Manifest } from "../../src/threads/manifest";
import { loadRelease, releaseDocs, storeFiles } from "../../src/threads/releases";
import { scan } from "../../src/threads/scan";

const enc = (s: string) => new TextEncoder().encode(s);
const manifest = (more: object = {}) =>
  Manifest.parse({ name: "doc-net", version: "1.0.0", author: "t", hosts: [], permissions: [], ...more });

describe("a release's README, CHANGELOG and icon", () => {
  test("are read from its stored files, the icon as a data URL", () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-"));
    const m = manifest({ display_name: "Doc Net", description: "A test.", icon: "icon.svg", categories: ["research"] });
    const files = {
      "agx.json": enc(JSON.stringify(m)),
      "README.md": enc("# Doc Net\n\nSee https://example.com"),
      "CHANGELOG.md": enc("## 1.0.0"),
      "icon.svg": enc('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      "logic/worker.js": enc("export default {}"),
    };
    const hash = storeFiles(dir, m, files);
    const docs = releaseDocs(dir, hash);
    expect(docs.readme).toContain("# Doc Net");
    expect(docs.changelog).toBe("## 1.0.0");
    expect(docs.icon?.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(loadRelease(dir, hash).manifest.display_name).toBe("Doc Net");
  });

  test("a changed README is a new release", () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-"));
    const m = manifest();
    const a = storeFiles(dir, m, { "agx.json": enc(JSON.stringify(m)), "README.md": enc("one") });
    const b = storeFiles(dir, m, { "agx.json": enc(JSON.stringify(m)), "README.md": enc("two") });
    expect(a).not.toBe(b);
  });

  test("a release with none reads them as null", () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-"));
    const m = manifest();
    const hash = storeFiles(dir, m, { "agx.json": enc(JSON.stringify(m)) });
    expect(releaseDocs(dir, hash)).toEqual({ readme: null, changelog: null, icon: null });
  });
});

describe("the scan and what is only shown", () => {
  test("a link in a README or the SVG namespace in an icon is not an undeclared address", () => {
    const report = scan(manifest(), {
      "README.md": "Docs at https://example.com",
      "icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"/>',
    });
    expect(report.flags).toEqual([]);
    expect(report.skipped).toEqual(["README.md", "icon.svg"]);
  });

  test("the same address in code is still flagged", () => {
    expect(scan(manifest(), { "logic/worker.js": 'fetch("https://example.com")' }).flags).toEqual([
      "logic/worker.js: undeclared address https://example.com",
    ]);
  });
});

describe("the display fields", () => {
  test("a category outside the list is refused", () => {
    expect(() => manifest({ categories: ["casino"] })).toThrow();
  });
  test("a description longer than one line's 100 characters is refused", () => {
    expect(() => manifest({ description: "x".repeat(101) })).toThrow();
  });
});
