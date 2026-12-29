# design-sync NOTES — SettleFreight UI

Imports the shadcn/ui primitives in `apps/web/components/ui/*` into the claude.ai/design
project. This repo is a Next.js **app**, not a published component library, so the build
is off the converter's default path. Key facts a re-sync needs:

## Build shape (package, synth-entry)

- No `dist/` and no per-component package. `cfg.entry` points at a **non-existent** marker
  path (`./apps/web/.ds-synth-entry`) on purpose: it (a) makes `resolveDistEntry` return null
  so the converter **synthesizes** the bundle entry from `cfg.srcDir`, and (b) its `dirname`
  (`apps/web`) walks up to the repo-root `package.json`, so `PKG_DIR` = repo root. The
  `[NO_DIST] --entry … doesn't exist` line in the build log is **expected**, not an error.
- `cfg.srcDir = apps/web/components/ui` scopes discovery to the 11 primitives.
- `cfg.tsconfig = apps/web/tsconfig.json` resolves the `@/*` alias (`@/lib/utils`,
  `@/components/ui/card`) during esbuild bundling.
- `--node-modules ./node_modules` (repo root) — has react, @types/react, radix, cva, lucide.
- Synth-entry has **no shipped `.d.ts`**, so prop contracts are hand-written in
  `cfg.dtsPropsFor` (one entry per carded component). If you add/change a component's API,
  update its `dtsPropsFor` body too — there's no type tree to read from.

## Styling — Tailwind is compiled separately

- The components are styled by Tailwind v4 utility classes that **do not exist as a shipped
  stylesheet**. `ds-tailwind/compile.mjs` runs the repo's own `@tailwindcss/postcss` over
  `ds-tailwind/input.css` (tokens copied from `apps/web/app/globals.css` + `@source` scanning
  the ui dir and the previews dir) to produce `ds-tailwind/ds-styles.css`, which is `cfg.cssEntry`.
- **Always run `node ds-tailwind/compile.mjs` before `package-build`** so the stylesheet covers
  any classes new previews use. (Previews currently use inline styles for layout glue + real
  components, so this is belt-and-suspenders, but keep it.)

## Subcomponents

- `cfg.componentSrcMap` sets the 18 sub-parts (CardHeader, SelectItem, TableRow, TabsTrigger, …)
  to `null` so they don't get standalone cards — but they **stay on `window.SettleFreightUI`**
  (the synth bundle `export *`s everything) and are composed inside their parent's preview.
  Previews import them from `"settlefreight"` (the PKG specifier; the shim re-exports the global).

## Guidelines excluded

- `cfg.guidelinesGlob = []` — the repo's `docs/` holds the product PRD + user manual (freight
  workflows), not design guidance. Don't let the default glob pull them in.

## Previews

- Authored directly by the orchestrator (set is small + simple), not via subagent fan-out.
- Each `.design-sync/previews/<Name>.tsx` exports PascalCase component functions (one per cell).
- `lucide-react` icons (StatCard, etc.) bundle into the preview from node_modules — fine.

## Known render warns

- `StatCard` floor card was `[RENDER_THIN]` before authoring — resolved by the authored preview.
  No standing warns now.

## Re-sync risks (what can silently go stale)

- **`cfg.dtsPropsFor` is hand-maintained.** If `apps/web/components/ui/*` props change (new Button
  variant, StatCard prop), the emitted `.d.ts` will NOT reflect it until you edit `dtsPropsFor`.
  This is the most likely drift. Consider eyeballing the ui sources vs the dtsPropsFor bodies.
- **Token block in `ds-tailwind/input.css` is copied from `globals.css`.** If the app changes its
  theme tokens, re-copy the `:root` + `@theme inline` blocks, then recompile.
- **`.next/` under `apps/web`** adds a few `.d.ts` to the loadDts glob (harmless; dtsPropsFor
  short-circuits prop extraction).
- **Select open state** isn't previewed (Radix overlay can't position in a static headless
  render) — the closed trigger is shown deliberately.
- Built against Tailwind v4.3.1 / Playwright chromium-headless-shell 1228. A major Tailwind bump
  could change generated class names; recompile + re-validate.
