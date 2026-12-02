// Copies the registry (built with a path placeholder) and the usage examples into this package.
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const pkg = path.resolve(import.meta.dirname, "..")
const repo = path.resolve(pkg, "../..")
const registryDir = path.join(pkg, "registry")
const previewsDir = path.join(pkg, "previews")

execFileSync(process.execPath, [path.join(repo, "scripts/build-registry.mjs")], {
  cwd: repo,
  stdio: "inherit",
  env: { ...process.env, REGISTRY_OUT: registryDir, REGISTRY_BASE: "{{OCEAN_UIUX_REGISTRY}}" },
})

const items = JSON.parse(fs.readFileSync(path.join(registryDir, "registry.json"), "utf8")).items
fs.rmSync(previewsDir, { recursive: true, force: true })
fs.mkdirSync(previewsDir)
let copied = 0
for (const slug of items.flatMap((i) => i.meta?.examples ?? [])) {
  const src = path.join(repo, "components/previews", `${slug}.tsx`)
  if (!fs.existsSync(src)) throw new Error(`missing preview for example "${slug}": ${src}`)
  fs.copyFileSync(src, path.join(previewsDir, `${slug}.tsx`))
  copied++
}
// Built-in themes: the gallery's accent presets. [data-accent] blocks override brand tokens only.
const globals = fs.readFileSync(path.join(repo, "app/globals.css"), "utf8")
const parseVars = (body) => Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))
const themes = []
for (const m of globals.matchAll(/^\[data-accent="([\w-]+)"\]\s*\{([^}]*)\}/gm)) {
  const dark = globals.match(new RegExp(`^\\.dark\\[data-accent="${m[1]}"\\]\\s*\\{([^}]*)\\}`, "m"))
  themes.push({ name: m[1], light: parseVars(m[2]), ...(dark ? { dark: parseVars(dark[1]) } : {}) })
}
fs.writeFileSync(path.join(pkg, "themes.json"), JSON.stringify([{ name: "neutral", light: {} }, ...themes], null, 2) + "\n")
console.log(`bundled ${themes.length + 1} themes`)
console.log(`bundled ${items.length} registry items and ${copied} usage examples into ${path.relative(repo, pkg)}`)
