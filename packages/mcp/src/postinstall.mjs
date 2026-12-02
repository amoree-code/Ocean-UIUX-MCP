import fs from "node:fs"
import path from "node:path"

// The shadcn CLI re-applies its RTL transform to files that already carry `rtl:` variants, which
// leaves doubled tokens like `rtl:translate-x-1/2 rtl:translate-x-1/2`. Collapse adjacent repeats.
const DOUBLED_RTL = /(\brtl:[^\s"'`]+)(?:\s+\1(?![^\s"'`]))+/g
export function dedupeRtlClasses(source) {
  return source.replace(DOUBLED_RTL, "$1")
}

export function dedupeInstalled(cwd, since) {
  let fixed = 0
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name)
      if (e.isDirectory()) walk(f)
      else if (/\.tsx?$/.test(e.name) && fs.statSync(f).mtimeMs >= since) {
        const before = fs.readFileSync(f, "utf8")
        const after = dedupeRtlClasses(before)
        if (after !== before) (fs.writeFileSync(f, after), fixed++)
      }
    }
  }
  for (const d of ["components", "src/components", "hooks", "src/hooks"]) {
    const dir = path.join(cwd, d)
    if (fs.existsSync(dir)) walk(dir)
  }
  return fixed
}

