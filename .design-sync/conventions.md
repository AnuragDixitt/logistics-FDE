# SettleFreight UI — conventions

A shadcn/ui-based React kit (Radix primitives + Tailwind v4 + class-variance-authority) for freight-settlement consoles. Light, minimalist black-and-white theme with an Apple-style blue accent. All components are on `window.SettleFreightUI`.

## Setup — no provider needed

Components are styled entirely by the shipped stylesheet (`styles.css`, which imports the compiled `_ds_bundle.css`). There is **no theme provider, context, or wrapper to mount** — render any component directly and it is styled. Design tokens are plain CSS custom properties defined on `:root`, so they are available everywhere the stylesheet loads.

## Styling idiom — Tailwind v4 utilities + CSS-variable tokens

This is a **Tailwind utility-class** system, not a styled-props one. Every component takes a `className` prop merged with `tailwind-merge` (so your classes override the defaults cleanly). Style your own layout glue with Tailwind utilities, and reach for the design tokens (below) when you need a raw value.

Token vocabulary — semantic colors (use as `bg-*` / `text-*` / `border-*` utilities, or `var(--token)` directly):

- Surfaces & text: `--background`, `--foreground`, `--card` / `--card-foreground`, `--popover` / `--popover-foreground`, `--muted` / `--muted-foreground`
- Intent: `--primary` / `--primary-foreground`, `--secondary` / `--secondary-foreground`, `--accent` / `--accent-foreground`, `--destructive`
- Lines & focus: `--border`, `--input`, `--ring`; radius scale: `--radius` (→ `rounded-sm/md/lg/xl`)
- Apple accent palette (buttons, highlights): `--apple-blue`, `--apple-ink`, `--apple-surface`, `--apple-border`

Common utility families used throughout: layout (`flex`, `grid`, `gap-*`, `items-*`, `justify-*`), spacing (`p-*`, `px-*`, `m-*`), color keyed to the tokens (`bg-card`, `text-muted-foreground`, `bg-primary`, `border-input`), radius (`rounded-lg`, `rounded-xl`), type (`text-sm`, `text-xs`, `font-medium`, `font-semibold`).

## Component API highlights

- `Button` — `variant`: `default | destructive | outline | secondary | ghost | link`; `size`: `default | sm | lg | icon`. `default` is the Apple-blue primary.
- `Badge` — `variant`: `default | secondary | destructive | outline`.
- `Card` — compose with `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter`.
- `Select` — compose `Select` > `SelectTrigger` > `SelectValue`, plus `SelectContent` > `SelectItem`.
- `Table` — compose with `TableHeader`, `TableBody`, `TableRow`, `TableHead`, `TableCell`.
- `Tabs` — compose with `TabsList`, `TabsTrigger`, `TabsContent` (set `defaultValue`).
- `StatCard` — dashboard metric tile: `icon` (a component, e.g. a lucide icon), `label`, `value`, `sub`, `accent`: `blue | green | amber | red | violet | neutral`, optional `badge` + `badgeTone`.
- Also: `Input`, `Textarea`, `Label` (use `htmlFor`), `Separator` (`orientation`).

The sub-parts (`CardHeader`, `SelectItem`, `TableRow`, `TabsTrigger`, …) are all on `window.SettleFreightUI` even though they share their parent's card — import and compose them freely.

## Where the truth lives

Read `styles.css` and its import `_ds_bundle.css` for the exact tokens and generated utilities. Each component's `.d.ts` is its prop contract and its `.prompt.md` has usage notes.

## Idiomatic example

```tsx
// A settlement summary tile — library components for the controls,
// Tailwind utilities + tokens for your own layout.
<Card className="max-w-sm">
  <CardHeader>
    <CardTitle>Settlement #SF-20481</CardTitle>
    <CardDescription>Mumbai → Delhi · Trip TR-1183</CardDescription>
  </CardHeader>
  <CardContent className="text-sm">
    <div className="flex justify-between py-1">
      <span className="text-muted-foreground">Net payable</span>
      <span className="font-semibold">₹86,600</span>
    </div>
  </CardContent>
  <CardFooter className="justify-between">
    <Badge variant="secondary">Awaiting POD</Badge>
    <Button size="sm">Approve</Button>
  </CardFooter>
</Card>
```
