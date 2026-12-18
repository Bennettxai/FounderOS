# Vendored from Paradev

The TERMINAL tab's tab bar, split panes and menus are Paradev's own pane engine
and UI kit, copied here from its source so the tab looks and behaves like
Paradev's workspace screen.

- **Source:** https://github.com/ParadevAI/Paradev (Paradev, formerly Superset)
- **Commit:** `e86e70da08371117f60b353b7523478643d384f8` (2026-12-10)
- **License:** MIT, Copyright (c) 2025-2026 Superset Inc. Full text in
  [`../../../licenses/MIT-Paradev.txt`](../../../licenses/MIT-Paradev.txt) and
  in [`../../../THIRD_PARTY_NOTICES.md`](../../../THIRD_PARTY_NOTICES.md).

The files are kept as Paradev wrote them, so a later update is a re-copy and a
diff. Do not restyle or refactor them here; build around them in
`src/renderer/terminal/` and `src/renderer/paradev/`.

## What was taken

### `panes/` from `packages/panes/src/` (the `@superset/panes` package)

The whole directory, same layout: the store (`core/store`), pane transfer
(`core/transfer`), the `<Workspace>` component with its tab bar, tabs, panes,
pane header, context menu, drop zones and error boundary (`react/components`),
and the hooks (`react/hooks`). Paradev's nine test files came along and run in
this app's own test run (see below).

Left out: every `*.stories.tsx` file and `react/components/Workspace/fixtures.tsx`
(Storybook only).

### `ui/` from `packages/ui/src/` (the `@superset/ui` package)

Only the files `panes/` and our own TERMINAL chrome import, plus what those
import. Same layout as upstream:

| File here | What it is |
| --- | --- |
| `ui/lib/utils.ts` | `cn()` (clsx + tailwind-merge) |
| `ui/lib/header-controls.ts` | shared class names for header buttons |
| `ui/hooks/use-run-after-menu-close.ts` | run an action once a menu has closed |
| `ui/hooks/use-overflow-fade.ts` | which edges of a scroller overflow |
| `ui/components/ui/button.tsx` | Button |
| `ui/components/ui/context-menu.tsx` | ContextMenu (Radix) |
| `ui/components/ui/dropdown-menu.tsx` | DropdownMenu (Radix) |
| `ui/components/ui/resizable.tsx` | ResizablePanelGroup / Panel / Handle |
| `ui/components/ui/tooltip.tsx` | Tooltip (Radix) |
| `ui/components/overflow-fade/fade-edge.css` | the edge-fade utilities |
| `ui/components/overflow-fade/OverflowFadeContainer/*` | scroller that fades its edges |
| `ui/components/overflow-fade/OverflowFadeText/*` | one line of text that fades when cut off |

Nothing else from `packages/ui` is here. In particular the `ai-elements`
components, the input-group stories and Paradev's agent presets were not
taken.

## Local modifications

One file differs from upstream:

- `panes/react/components/Workspace/components/Tab/components/Pane/components/PaneErrorBoundary/PaneErrorBoundary.tsx`:
  the `override` modifier was added to four class members (`state`,
  `componentDidCatch`, `componentDidUpdate`, `render`). This app's `tsconfig.json`
  sets `noImplicitOverride`, which Paradev's does not; without the modifier the
  file does not typecheck here (TS4114). No behaviour change.

Every other file is byte-for-byte the upstream file. To check:

```bash
diff -r <paradev>/packages/panes/src desktop/src/vendor/paradev/panes
```

(expect only the stories, `fixtures.tsx` and the one file above to differ).

## How the import names still work

The vendored files import `@superset/panes`, `@superset/ui/button`,
`@lingui/react/macro` and so on. Nothing here is rewritten; one table,
`desktop/scripts/paradev-aliases.ts`, tells Vite, Vitest and TypeScript which
file each name means. It repeats the `exports` map of Paradev's
`packages/ui/package.json` for the files above.

- `@lingui/react/macro` is a compile-time macro in Paradev. Here it points at
  `src/renderer/paradev/lingui-macro.tsx`, a small stand-in: `Trans` renders
  its children and `useLingui().t` returns the English message as written.
- `bun:test` (Paradev's tests are written for `bun test`) points at
  `tests/shims/bun-test.ts`, which hands back Vitest's functions, so
  `npm test` runs Paradev's tests for the engine too.

## Styling

Paradev's components are styled with Tailwind v4 classes over its theme
tokens. Neither is global here: see `src/renderer/index.css` and
`src/renderer/paradev/paradev.css` for how they are kept inside the TERMINAL
tab.
