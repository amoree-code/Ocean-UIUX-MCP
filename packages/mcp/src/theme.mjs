// Theme layer: built-in accent presets (extracted from the gallery at bundle time) and a
// re-applicable CSS block written into a project's globals.css.
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const START = "/* ocean-theme:start (managed by ocean-uiux-mcp apply_theme; re-run to replace) */"
export const END = "/* ocean-theme:end */"
const VAR = /^--[a-z0-9-]+$/
const VALUE = /^[^;{}<>]+$/

export function loadThemes() {
  return JSON.parse(fs.readFileSync(path.join(HERE, "../themes.json"), "utf8"))
}

function declarations(vars) {
  return Object.entries(vars)
    .map(([k, v]) => {
      if (!VAR.test(k)) throw new Error(`Invalid CSS variable name "${k}" (expected --kebab-case)`)
      if (!VALUE.test(String(v))) throw new Error(`Invalid value for ${k}: "${v}"`)
      return `  ${k}: ${String(v).trim()};`
    })
    .join("\n")
}

export function themeBlock({ light = {}, dark = {}, radius }) {
  const root = { ...(radius != null ? { "--radius": `${radius}rem` } : {}), ...light }
  const parts = [START]
  if (Object.keys(root).length) parts.push(`:root {\n${declarations(root)}\n}`)
  if (Object.keys(dark).length) parts.push(`.dark {\n${declarations(dark)}\n}`)
  parts.push(END)
  return parts.join("\n")
}

/** Insert or replace the managed block at the end of the stylesheet so it wins over :root/.dark above it. */
export function upsertBlock(css, block) {
  const a = css.indexOf(START)
  const b = css.indexOf(END)
  if (a !== -1 && b > a) return css.slice(0, a).trimEnd() + "\n\n" + block + "\n" + css.slice(b + END.length).replace(/^\n+/, "\n")
  return css.trimEnd() + "\n\n" + block + "\n"
}

export function cssPathFor(cwd) {
  const cj = path.join(cwd, "components.json")
  if (!fs.existsSync(cj)) throw new Error(`${cwd} has no components.json. Call init_project first.`)
  const rel = JSON.parse(fs.readFileSync(cj, "utf8")).tailwind?.css
  if (!rel) throw new Error("components.json has no tailwind.css path")
  const file = path.join(cwd, rel)
  if (!fs.existsSync(file)) throw new Error(`Stylesheet ${rel} not found in ${cwd}`)
  return file
}

export function applyTheme(cwd, { theme, radius, variables, darkVariables }) {
  let light = {}
  let dark = {}
  if (theme) {
    const t = loadThemes().find((x) => x.name === theme)
    if (!t) throw new Error(`Unknown theme "${theme}". Available: ${loadThemes().map((x) => x.name).join(", ")}`)
    light = { ...t.light }
    dark = { ...(t.dark ?? t.light) }
  }
  light = { ...light, ...(variables ?? {}) }
  dark = { ...dark, ...(darkVariables ?? variables ?? {}) }
  if (radius != null && !(Number(radius) >= 0 && Number(radius) <= 2)) throw new Error("radius must be a number of rem between 0 and 2")
  if (!theme && !variables && !darkVariables && radius == null) throw new Error("Pass a theme, radius, or variables.")
  const file = cssPathFor(cwd)
  fs.writeFileSync(file, upsertBlock(fs.readFileSync(file, "utf8"), themeBlock({ light, dark, radius })))
  return { file: path.relative(cwd, file), light: Object.keys(light).length, dark: Object.keys(dark).length }
}
