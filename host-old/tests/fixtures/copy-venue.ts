// Puts `venue.js` into each fixture thread on the kit that imports it (see venue.js).
import { copyFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dir;
for (const group of readdirSync(here, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.endsWith("-threads"))) {
  for (const t of readdirSync(join(here, group.name))) {
    const worker = join(here, group.name, t, "logic/worker.js");
    try {
      if (readFileSync(worker, "utf8").includes('"./venue.js"')) copyFileSync(join(here, "venue.js"), join(here, group.name, t, "logic/venue.js"));
    } catch {}
  }
}
