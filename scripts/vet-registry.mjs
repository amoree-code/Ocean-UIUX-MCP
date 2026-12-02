// Curation gate for registry items. Fails on hard problems; prints RTL warnings.
// Usage: node scripts/vet-registry.mjs
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const ALLOWED_UPSTREAMS = new Set(["shadcn", "kibo-ui", "diceui", "magicui", "cult-ui"]);
// License checked via the GitHub license API / official terms. Move an entry out of here only with proof.
const UNVERIFIED_LICENSE = new Set([]);
const PHYSICAL = /\b(?:-?m[lr]|-?p[lr]|-?left|-?right|text-(?:left|right)|rounded-[lr](?:-|\b)|border-[lr]\b)-?(?:\d|\[|auto|full|px|\b)/g;
const abs = /\/Users\/|C:\\\\Users/;

const notices = existsSync("packages/mcp/THIRD_PARTY_NOTICES.md") ? readFileSync("packages/mcp/THIRD_PARTY_NOTICES.md", "utf8").toLowerCase() : "";
const errors = [];
const warns = [];

const registry = JSON.parse(readFileSync("public/r/registry.json", "utf8"));
if (!registry.name || !Array.isArray(registry.items) || !registry.items.length) errors.push("public/r/registry.json: missing name or items");
for (const it of registry.items ?? []) {
  if (!it.name || !it.type) errors.push(`registry item without name/type: ${JSON.stringify(it).slice(0, 80)}`);
  const f = `public/r/${it.name}.json`;
  if (!existsSync(f)) errors.push(`registry.json lists ${it.name} but ${f} is missing`);
}

for (const up of readdirSync("registry/upstream")) {
  if (!ALLOWED_UPSTREAMS.has(up)) errors.push(`upstream "${up}" is not on the allow-list (license/maintenance not vetted)`);
  if (UNVERIFIED_LICENSE.has(up)) errors.push(`upstream "${up}": license not verified (GitHub API gives no SPDX id); confirm before redistributing in the npm bundle`);
  else if (up !== "shadcn" && !notices.replace(/-/g, " ").includes(up.replace(/-/g, " "))) errors.push(`upstream "${up}" is missing from THIRD_PARTY_NOTICES.md`);
  for (const file of readdirSync(join("registry/upstream", up)).filter((x) => x.endsWith(".json"))) {
    const item = JSON.parse(readFileSync(join("registry/upstream", up, file), "utf8"));
    for (const fl of item.files ?? []) {
      const c = fl.content ?? "";
      if (abs.test(c)) errors.push(`${up}/${file}: absolute local path in ${fl.path}`);
      if (up !== "shadcn" && /tsx$/.test(fl.path ?? "")) {
        const hits = [...new Set(c.match(PHYSICAL) ?? [])];
        if (hits.length) warns.push(`${up}/${file}: physical (non-RTL) classes ${hits.slice(0, 5).join(", ")}`);
      }
    }
  }
}

warns.forEach((w) => console.warn("WARN ", w));
errors.forEach((e) => console.error("ERROR", e));
console.log(`vet-registry: ${registry.items?.length ?? 0} items, ${errors.length} errors, ${warns.length} RTL warnings`);
process.exit(errors.length ? 1 : 0);
