// The theme setting (9.1 A6): the settings page writes the same `theme` key
// the boot bootstrap in index.html reads, and the bootstrap applies it.
// Proves by running the bootstrap's inline script against stubbed
// localStorage/document — exactly what it does before first paint.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

const INDEX_HTML = join(import.meta.dir, "../index.html");

function bootstrap(): string {
  const html = readFileSync(INDEX_HTML, "utf8");
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  if (!match) throw new Error("no inline bootstrap script");
  return match[1];
}

function apply(stored: string | null, dark: boolean) {
  const attrs = new Map<string, string>();
  const classes = new Set<string>();
  const sandbox: Record<string, unknown> = {
    window: {
      localStorage: { getItem: (k: string) => (k === 'theme' ? stored : null) },
      matchMedia: () => ({ matches: dark }),
    },
    document: {
      documentElement: {
        classList: {
          add: (c: string) => void classes.add(c),
          remove: (...cs: string[]) => cs.forEach((c) => classes.delete(c)),
        },
        setAttribute: (k: string, v: string) => void attrs.set(k, v),
        removeAttribute: (k: string) => void attrs.delete(k),
        style: {},
      },
    },
  };
  runInNewContext(bootstrap(), sandbox);
  return { attrs, classes };
}

describe("the theme setting", () => {
  test("choosing light writes the key the bootstrap reads; the bootstrap applies it", () => {
    const r = apply("light", false);
    expect(r.attrs.get("data-theme")).toBe("light");
    expect(r.classes.has("light")).toBe(true);
  });

  test("choosing dark writes the key the bootstrap reads; the bootstrap applies it", () => {
    const r = apply("dark", false);
    expect(r.attrs.get("data-theme")).toBe("dark");
    expect(r.classes.has("dark")).toBe(true);
  });

  test("choosing auto follows the system preference", () => {
    expect(apply("auto", true).classes.has("dark")).toBe(true);
    expect(apply("auto", true).attrs.has("data-theme")).toBe(false);
    expect(apply("auto", false).classes.has("light")).toBe(true);
    expect(apply("auto", false).attrs.has("data-theme")).toBe(false);
  });

  test("the settings page writes the same key", () => {
    // 9.1b: the old app's settings page is the tree (routes/_main/settings.tsx),
    // themed through next-themes writing both `class` (for Tailwind `.dark`)
    // and `data-theme`. It writes the `theme` key with light/dark/system,
    // which the bootstrap in index.html reads (falling back to system on
    // anything other than light/dark).
    const page = readFileSync(join(import.meta.dir, "../src/routes/_main/settings.tsx"), "utf8");
    const providers = readFileSync(join(import.meta.dir, "../src/providers/index.tsx"), "utf8");
    expect(page).toContain('setTheme("light")');
    expect(page).toContain('setTheme("dark")');
    expect(page).toContain('setTheme("system")');
    expect(providers).toContain('attribute={["class", "data-theme"]}');
  });
});
