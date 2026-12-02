// MCP server: exposes the Ocean UI/UX shadcn registry to any MCP client.
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"

import { VERSION } from "./registry.mjs"

const STOP_WORDS = new Set(["a", "an", "and", "or", "the", "for", "with", "of", "to", "in", "component", "components"])

export const INSTRUCTIONS = [
  "Ocean UI/UX is a shadcn/ui registry: official shadcn components (radix-nova style, RTL-ready",
  "logical classes) plus vetted community components (@kibo-ui, @diceui, @magicui).",
  "Whenever the user names a UI component or asks for UI (button, data table, date picker, kanban,",
  "stepper, sidebar, chart…) in a React/Next.js project, use these tools instead of writing the",
  "component from scratch: search_components → get_component (for usage) → add_components.",
  "If the project has no components.json, call init_project first. Always pass the project root",
  "as an absolute cwd. For Arabic/Kurdish UIs, add `direction`, wrap the app in DirectionProvider",
  "and set <html dir lang> — components use logical classes and flip automatically.",
].join(" ")

function normalise(name) {
  return name.trim().toLowerCase().replace(/^@ocean\//, "").replace(/\s+/g, "-")
}

export function findItem(items, name) {
  const key = normalise(name)
  return items.find((i) => i.name === key || normalise(i.title) === key)
}

export function search(items, { query, category } = {}) {
  const terms = (query ?? "").toLowerCase().split(/\s+/).filter((t) => t && !STOP_WORDS.has(t))
  return items
    .filter((i) => i.categories?.length) // internal dependency items stay hidden
    .filter((i) => !category || i.categories.some((c) => c.toLowerCase() === category.toLowerCase()))
    .map((i) => {
      const hay = [i.name, i.title, i.description, ...i.categories, i.meta?.source].join(" ").toLowerCase()
      const s = terms.length
        ? terms.reduce((n, t) => n + (i.name === t ? 10 : i.name.includes(t) ? 4 : hay.includes(t) ? 1 : 0), 0)
        : 1
      return { i, s }
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i.name.localeCompare(b.i.name))
    .map(({ i }) => summary(i))
}

function summary(i) {
  return {
    name: i.name,
    title: i.title,
    category: i.categories?.[0] ?? "Dependency",
    source: i.meta?.source,
    description: i.description,
  }
}

async function detectShadcnRunner() {
  if (process.env.OCEAN_UIUX_SHADCN) return process.env.OCEAN_UIUX_SHADCN.split(" ")
  const ok = (cmd) =>
    new Promise((resolve) => {
      const p = spawn(cmd, ["--version"], { stdio: "ignore", shell: process.platform === "win32" })
      p.on("error", () => resolve(false))
      p.on("exit", (code) => resolve(code === 0))
    })
  // pnpm dlx first: it caches cleanly and avoids broken npx caches.
  if (await ok("pnpm")) return ["pnpm", "dlx", "shadcn@latest"]
  return ["npx", "-y", "shadcn@latest"]
}

function run(argv, cwd, timeoutMs = 10 * 60_000) {
  return new Promise((resolve) => {
    const [cmd, ...args] = argv
    const child = spawn(cmd, args, { cwd, env: { ...process.env, CI: "1" }, shell: process.platform === "win32" })
    let out = ""
    child.stdout.on("data", (d) => (out += d))
    child.stderr.on("data", (d) => (out += d))
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs)
    child.on("error", (e) => {
      clearTimeout(timer)
      resolve({ code: -1, out: `${out}\n${e.message}` })
    })
    child.on("exit", (code, signal) => {
      clearTimeout(timer)
      const clean = out.split("\n").filter((l) => !l.startsWith("Progress:")).join("\n").trim()
      resolve({ code: signal ? `killed (${signal}, timeout ${timeoutMs / 1000}s)` : code, out: clean })
    })
  })
}

const text = (value) => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
})
const fail = (message) => ({ content: [{ type: "text", text: message }], isError: true })

function projectProblem(cwd) {
  if (!path.isAbsolute(cwd)) return `cwd must be an absolute path, got "${cwd}"`
  if (!fs.existsSync(path.join(cwd, "package.json"))) return `No package.json in ${cwd}. Pass the project root.`
  return null
}

/**
 * @param {ReturnType<import("./registry.mjs").createRegistry>} registry
 * @param {{ runner?: string[], only?: string[] }} [options] `only`: registered tool names — restrict
 *   what a transport exposes (e.g. a remote HTTP deployment can't touch a caller's filesystem, so it
 *   should only register the read-only tools, not add_components/init_project).
 */
export function createServer(registry, { runner, only } = {}) {
  let shadcn = runner ? Promise.resolve(runner) : null
  const shadcnCmd = () => (shadcn ??= detectShadcnRunner())

  const server = new McpServer({ name: "ocean-uiux-mcp", version: VERSION }, { instructions: INSTRUCTIONS })
  const registerTool = (name, config, handler) => {
    if (only && !only.includes(name)) return
    server.registerTool(name, config, handler)
  }

  registerTool(
    "search_components",
    {
      title: "Search components",
      description:
        "Find components in the Ocean UI/UX registry by name or purpose (English or Arabic keywords). Empty query lists everything.",
      inputSchema: {
        query: z.string().optional().describe("e.g. 'date', 'table', 'drag', 'upload', 'جدول'"),
        category: z
          .string()
          .optional()
          .describe("Forms & Inputs, Overlays, Navigation, Data Display, Feedback, Utilities"),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      const hits = search(await registry.items(), args)
      return text(hits.length ? hits : `No component matches "${args.query}". Call search_components with no query to list all.`)
    }
  )

  registerTool(
    "get_component",
    {
      title: "Get component",
      description:
        "Details for one component: npm and registry dependencies, files, a working usage example, docs link. include_source adds the full source.",
      inputSchema: {
        name: z.string().describe("registry name or title, e.g. 'button', 'tags-input', 'Date Picker'"),
        include_source: z.boolean().optional().describe("include full component source (large)"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ name, include_source }) => {
      const items = await registry.items()
      const found = findItem(items, name)
      if (!found) {
        const near = search(items, { query: name.replace(/[-_]/g, " ") }).slice(0, 5).map((i) => i.name)
        return fail(`No component "${name}".${near.length ? ` Did you mean: ${near.join(", ")}?` : ""}`)
      }
      const full = await registry.item(found.name)
      const usage = registry.examples(found.meta?.examples)
      // The example may use sibling components (a Badge inside a Card) that the install doesn't pull in.
      const known = new Set(items.map((i) => i.name))
      const provided = new Set([found.name, ...(full.registryDependencies ?? []).map((d) => path.basename(d, ".json"))])
      const alsoNeeds = [
        ...new Set(usage.flatMap((u) => [...u.code.matchAll(/from "@\/components\/ui\/([\w-]+)"/g)].map((m) => m[1]))),
      ].filter((n) => known.has(n) && !provided.has(n))
      const allNames = [found.name, ...alsoNeeds]
      return text({
        ...summary(found),
        install: `add_components({ names: [${allNames.map((n) => `"${n}"`).join(", ")}], cwd: "<project root>" })`,
        ...(alsoNeeds.length ? { usageAlsoNeeds: alsoNeeds } : {}),
        dependencies: full.dependencies ?? [],
        registryDependencies: (full.registryDependencies ?? []).map((d) => path.basename(d, ".json")),
        files: full.files.map((f) => f.target ?? f.path),
        usage: usage.length ? usage : "No usage example bundled; call again with include_source.",
        docs: full.meta?.links?.docs ?? full.meta?.upstream,
        ...(include_source ? { source: full.files.map((f) => ({ path: f.path, content: f.content })) } : {}),
      })
    }
  )

  registerTool(
    "list_themes",
    {
      title: "List built-in themes",
      description: "Built-in color themes (the gallery's accent presets) that apply_theme can write into a project.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      const { loadThemes } = await import(/* turbopackIgnore: true */ "./theme.mjs")
      return text(loadThemes().map((t) => ({ name: t.name, primary: t.light["--primary"] ?? "(project default)", hasDarkVariant: !!t.dark })))
    }
  )

  registerTool(
    "apply_theme",
    {
      title: "Apply a theme to a project",
      description:
        "Write a theme into the project's stylesheet (path from components.json) as a managed block at the end, so re-running replaces it. " +
        "Pick a built-in theme (list_themes), set radius, and/or override any shadcn CSS variable for light and dark. " +
        "Use theme 'neutral' to reset. Cloned themes from clone_style_from_url can be passed as variables/dark_variables.",
      inputSchema: {
        cwd: z.string().describe("absolute path to the project root"),
        theme: z.string().optional().describe("built-in theme name, e.g. 'blue'"),
        radius: z.number().min(0).max(2).optional().describe("corner radius in rem, e.g. 0.625"),
        variables: z.record(z.string(), z.string()).optional().describe("light-mode overrides, e.g. {'--primary': 'oklch(0.55 0.2 260)'}; also used for dark unless dark_variables is set"),
        dark_variables: z.record(z.string(), z.string()).optional().describe("dark-mode overrides"),
      },
      annotations: { destructiveHint: false },
    },
    async ({ cwd, theme, radius, variables, dark_variables }) => {
      const problem = projectProblem(cwd)
      if (problem) return fail(problem)
      try {
        const { applyTheme } = await import(/* turbopackIgnore: true */ "./theme.mjs")
        const r = applyTheme(cwd, { theme, radius, variables, darkVariables: dark_variables })
        return text(`Applied theme to ${r.file} (${r.light} light and ${r.dark} dark variables). Re-run to change it.`)
      } catch (e) {
        return fail(e.message)
      }
    }
  )

  registerTool(
    "add_components",
    {
      title: "Add components to a project",
      description:
        "Install Ocean UI/UX components (plus their dependencies and npm packages) into a project via the shadcn CLI. Needs components.json — call init_project first if missing.",
      inputSchema: {
        names: z.array(z.string()).min(1).describe("registry names, e.g. ['button', 'kanban']"),
        cwd: z.string().describe("absolute path to the project root"),
        overwrite: z.boolean().optional().describe("overwrite existing files (default false)"),
      },
      annotations: { destructiveHint: false },
    },
    async ({ names, cwd, overwrite }) => {
      const problem = projectProblem(cwd)
      if (problem) return fail(problem)
      if (!fs.existsSync(path.join(cwd, "components.json"))) {
        return fail(`${cwd} has no components.json. Call init_project with this cwd first.`)
      }
      const items = await registry.items()
      const resolved = names.map((n) => [n, findItem(items, n)])
      const unknown = resolved.filter(([, i]) => !i).map(([n]) => n)
      if (unknown.length) return fail(`Unknown component(s): ${unknown.join(", ")}. Use search_components.`)
      const refs = await Promise.all(resolved.map(([, i]) => registry.itemRef(i.name)))
      const startedAt = Date.now() - 1000
      const { code, out } = await run([...(await shadcnCmd()), "add", ...refs, "-y", ...(overwrite ? ["--overwrite"] : [])], cwd)
      if (code !== 0) return fail(`shadcn add failed (exit ${code}):\n${out}`)
      // loaded lazily: only the write path needs it, and the hosted read-only route must not bundle its fs walk
      const { dedupeInstalled } = await import(/* turbopackIgnore: true */ "./postinstall.mjs")
      dedupeInstalled(cwd, startedAt)
      return text(`Installed ${resolved.map(([, i]) => i.name).join(", ")} into ${cwd}\n\n${out}`)
    }
  )

  registerTool(
    "init_project",
    {
      title: "Set up shadcn in a project",
      description:
        "Initialise shadcn in an existing React project (Next.js, Vite, …) with Radix, the nova style and RTL on — or create a new Next.js app by passing new_project_name.",
      inputSchema: {
        cwd: z.string().describe("absolute path: the project root, or the parent folder when creating a new app"),
        new_project_name: z
          .string()
          .regex(/^[a-z0-9-]+$/)
          .optional()
          .describe("create a new Next.js app with this name inside cwd"),
      },
    },
    async ({ cwd, new_project_name }) => {
      if (!path.isAbsolute(cwd) || !fs.existsSync(cwd)) return fail(`cwd must be an existing absolute path, got "${cwd}"`)
      const args = ["init", "-b", "radix", "-p", "nova", "--rtl", "-y", "--no-monorepo"]
      if (new_project_name) {
        if (fs.existsSync(path.join(cwd, new_project_name))) return fail(`${path.join(cwd, new_project_name)} already exists.`)
        args.push("-t", "next", "-n", new_project_name)
      } else {
        const problem = projectProblem(cwd)
        if (problem) return fail(`${problem} To create a new app, pass new_project_name.`)
        if (fs.existsSync(path.join(cwd, "components.json"))) return text(`${cwd} already has components.json — nothing to do.`)
      }
      const { code, out } = await run([...(await shadcnCmd()), ...args], cwd)
      if (code !== 0) return fail(`shadcn init failed (exit ${code}):\n${out}`)
      const root = new_project_name ? path.join(cwd, new_project_name) : cwd
      return text(
        `${out}\n\nProject ready at ${root}. For Arabic/Kurdish: add_components ["direction"], wrap the app in <DirectionProvider dir="rtl"> and set <html dir="rtl" lang="ar">.`
      )
    }
  )

  registerTool(
    "search_design_inspiration",
    {
      title: "Search design inspiration",
      description:
        "Best-effort web search for live sites matching a style descriptor (e.g. 'cyber sigilism dark dashboard'). " +
        "Returns candidate URLs to pass to clone_style_from_url — no API key, so treat results as a starting point, not a curated list.",
      inputSchema: {
        query: z.string().describe("style descriptor, e.g. 'brutalist saas landing page'"),
        limit: z.number().int().min(1).max(20).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ query, limit = 8 }) => {
      const { searchDesignInspiration } = await import("./clone.mjs")
      try {
        const hits = await searchDesignInspiration(query, limit)
        return text(hits.length ? hits : `No results for "${query}". Try a plainer descriptor, or pass a URL directly to clone_style_from_url.`)
      } catch (e) {
        return fail(`Search failed: ${e.message}`)
      }
    }
  )

  registerTool(
    "clone_style_from_url",
    {
      title: "Clone a live site's style into a shadcn theme",
      description:
        "Opens url in headless Chromium, reads its real CSS variables (or samples computed colors/radius/font when it has " +
        "none) for both light and dark, and maps them to shadcn's --background/--primary/--radius/... variable set. " +
        "Returns a portable JSON theme plus a ready-to-paste CSS block. Chromium downloads on first use (~150MB, one time). " +
        "If cwd is this Ocean UI/UX gallery repo, also wires the theme into the live accent picker directly (apply defaults to true there).",
      inputSchema: {
        url: z.string().url().describe("the live site to clone, e.g. https://linear.app"),
        name: z.string().optional().describe("display name for the theme; defaults to the site's hostname"),
        cwd: z.string().optional().describe("absolute project root — needed to auto-apply into this gallery repo"),
        apply: z.boolean().optional().describe("write the theme into cwd instead of only returning it"),
      },
    },
    async ({ url, name, cwd, apply }) => {
      const { extractStyle, themeCssBlock, applyToGalleryRepo } = await import("./clone.mjs")
      let theme
      try {
        theme = await extractStyle(url, { name })
      } catch (e) {
        return fail(`Could not clone ${url}: ${e.message}`)
      }
      const cssBlock = themeCssBlock(theme)
      let applied = null
      if (apply !== false && cwd) {
        if (!path.isAbsolute(cwd)) return fail(`cwd must be an absolute path, got "${cwd}"`)
        try {
          applied = applyToGalleryRepo(cwd, theme)
        } catch (e) {
          return fail(`Cloned "${theme.name}" but failed to apply it into ${cwd}: ${e.message}`)
        }
      }
      return text({
        ...theme,
        cssBlock,
        ...(applied
          ? { applied: `Wired into ${cwd} as data-accent="${theme.slug}" — pick it in the gallery's accent selector.` }
          : {
              howToApply: applied === null && cwd
                ? `${cwd} isn't the Ocean UI/UX gallery repo — paste cssBlock into its globals.css under :root/.dark, or a [data-theme="${theme.slug}"] selector, yourself.`
                : `Pass cwd (this gallery's root) to wire it in automatically, or paste cssBlock into your own globals.css.`,
            }),
      })
    }
  )

  return server
}
