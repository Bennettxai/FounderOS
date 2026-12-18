# Third-party notices

The FounderOS desktop workspace (`workspace/`) is original code except for the
files listed here. Most come from two open-source projects and are adapted
from, or follow the approach of, a file there; each says so in its header,
along with what was changed. One directory, `src/vendor/paradev/`, is
Paradev's own code copied as it is (its `README.md` lists every file and the
one edit). One more directory, `src/vendor/founderos-glass/`, is the FounderOS
Glass kit, which is not open source and keeps its own terms: see the next
section.

## FounderOS Glass (proprietary, not open source)

`src/vendor/founderos-glass/` holds 27 files of the FounderOS Glass kit
(`glassmorphic-components-founderos` v1.2.0, commit `e80c829`): its two
stylesheets, one helper, two hooks and 22 components, copied unchanged from
this repository's `web/src/`. Its `README.md` lists them.
Three more components (`ask`, `kbd`, `error-line`) were left out: two of them
do not pass this app's stricter type-check, and the kit's files are not
edited to make them.

Every file carries the line `© 2026 Brody Glanville. All rights reserved.
Proprietary and confidential; see LICENSE.`, and the kit's registry marks it
`UNLICENSED`. The copies here are the same bytes as the files in `web/src/`
and are under the same terms as there. The kit's files are not edited: this
app's overrides are in `src/renderer/glass.css`.

The kit needs **@base-ui/react 1.9.0** (MIT, Copyright (c) 2019 Material-UI
SAS), which the build bundles into the renderer along with what it depends on
(`@babel/runtime`, `@base-ui/utils`, `@floating-ui/react-dom`,
`@floating-ui/utils`, `reselect`, `use-sync-external-store`, all MIT).

## FounderOS brand art

`assets/brand/founderos-app-icon.png` and `src/renderer/assets/founderos-mark.png`
are byte copies of this repository's `desktop/resources/brand/founderos-app-icon.png`
and `founderos-mark.png` (the segmented "F" mark, the current FounderOS logo).
`assets/icon.png` and `assets/icon.icns` are that art cut
to Apple's icon shape by `scripts/make-icon.py`; the mark is never redrawn.
The files carry no licence of their own, and Apache-2.0 grants no trademark
rights: the mark is FounderOS's.

## Borrowed or adapted files

| File in `workspace/` | Source | License |
| --- | --- | --- |
| `forge.config.ts` (and the `electron-rebuild -f -o node-pty` step in `package.json`) | FounderOS-2.0 `desktop/forge.config.ts`, `desktop/package.json` | Apache-2.0 |
| `scripts/package-native.ts` (copying node-pty into the packaged app from a Forge hook) | FounderOS-2.0 `desktop/forge.config.ts` | Apache-2.0 |
| `vite.main.config.ts` | FounderOS-2.0 `desktop/vite.main.config.ts` | Apache-2.0 |
| `vite.preload.config.ts` | FounderOS-2.0 `desktop/vite.preload.config.ts` | Apache-2.0 |
| `src/main/window-options.ts` | FounderOS-2.0 `desktop/src/main/window-options.ts` | Apache-2.0 |
| `src/main/pty/env.ts` | Paradev `packages/host-service/src/terminal/env-strip.ts` and `env.ts` | MIT |
| `src/main/pty/manager.ts` (process-group hang-up, SIGKILL escalation) | Paradev `packages/pty-daemon/src/Pty/Pty.ts` | MIT |
| `src/renderer/assets/antigravity.svg` (usage bar and plan cards) | Paradev `apps/desktop/src/renderer/assets/app-icons/antigravity.svg` at `d30b0d58` | MIT |
| `src/renderer/terminal/key-translations.ts` | Paradev `apps/desktop/src/renderer/lib/terminal/line-edit-translations.ts`, `clipboard-shortcuts.ts`, `terminal-key-event-handler.ts` | MIT |
| `src/vendor/paradev/panes/**` (the tab and pane engine: store, `<Workspace>`, tab bar, split panes, pane header, context menu; copied whole, one file edited, see its `README.md`) | Paradev `packages/panes/src/**` | MIT |
| `src/vendor/paradev/ui/**` (the 13 UI kit files the engine and TERMINAL's chrome use: button, menus, tooltip, resizable panels, overflow fade; copied unchanged) | Paradev `packages/ui/src/**` | MIT |
| `src/renderer/paradev/paradev.css` (the dark theme's token values, the `@theme` map and the base rules, scoped to `.paradev` instead of `:root`) | Paradev `apps/desktop/src/renderer/globals.css` | MIT |
| `src/renderer/terminal/theme.ts` (the terminal's color palette) | Paradev `packages/shared/src/themes/built-in/ember.ts` | MIT |
| `src/renderer/terminal/terminal-runtime.ts` (one xterm per pane kept outside React, parked off screen while no pane shows it; fit/resize handling, link handler) | Paradev `apps/desktop/src/renderer/lib/terminal/terminal-runtime.ts`, `terminal-parking.ts`, `terminal-addons.ts` | MIT |
| `src/renderer/terminal/TerminalPane.tsx` (the mount/detach effect, the pane focus hook, the padded body) | Paradev `apps/desktop/src/renderer/routes/_authenticated/_dashboard/workspace/$workspaceId/hooks/usePaneRegistry/components/TerminalPane/TerminalPane.tsx` | MIT |
| `src/renderer/terminal/PresetsBar.tsx` (the row, its gear menu, the item button and its menu, with their class names) | Paradev `apps/desktop/.../workspace/$workspaceId/components/PresetsBar/**` | MIT |
| `src/renderer/terminal/AddTabMenu.tsx` | Paradev `apps/desktop/.../workspace/$workspaceId/components/AddTabMenu/AddTabMenu.tsx` | MIT |
| `src/renderer/terminal/pane-actions.tsx` (the header's split and close buttons; the pane menu's entries, order and wording) | Paradev `apps/desktop/.../workspace/$workspaceId/hooks/useDefaultPaneActions`, `useDefaultContextMenuActions` | MIT |
| `src/renderer/terminal/WorkspaceEmptyState.tsx` | Paradev `apps/desktop/.../workspace/$workspaceId/components/WorkspaceEmptyState`, `apps/desktop/src/renderer/screens/main/components/WorkspaceView/ContentView/TabsContent/components/EmptyTabActionButton` | MIT |
| `src/renderer/terminal/WorkspaceSidebar.tsx` (markup and class names of the header, the section header strip, the search field, the project row with its thumbnail letter and chevron, the workspace row, and the `+N −N` diff stat; written here, modelled on the source, no file copied) | Paradev `apps/desktop/src/renderer/routes/_authenticated/_dashboard/components/DashboardSidebar/**` (`DashboardSidebarHeader`, `DashboardSidebarSectionHeader`, `DashboardSidebarProjectsFilterInput`, `DashboardSidebarProjectRow`, `DashboardSidebarExpandedWorkspaceRow`), `.../_dashboard/components/DiffStatText`, `apps/desktop/src/renderer/routes/_authenticated/components/ProjectThumbnail` | MIT |
| `src/renderer/terminal/WorkspaceToolbar.tsx` (the side panel toggle; the Open split button with its menu and their class names; written here, modelled on the source) | Paradev `apps/desktop/src/renderer/routes/_authenticated/_dashboard/components/RightSidebarToggle`, `apps/desktop/.../workspace/$workspaceId/components/OpenInMenuButton`, `PathActionsMenuItems` | MIT |
| `src/renderer/terminal/SidebarToggle.tsx` (the sidebar's collapse button) | Paradev `apps/desktop/src/renderer/routes/_authenticated/_dashboard/components/SidebarToggle` | MIT |
| `src/renderer/terminal/RightPanel.tsx` (the panel's header: the tab buttons with their class names and compact mode, the refresh button) | Paradev `apps/desktop/.../workspace/$workspaceId/components/WorkspaceSidebar/components/SidebarHeader`, `apps/desktop/src/renderer/screens/main/components/WorkspaceView/RightSidebar/headerTabStyles` | MIT |
| `src/renderer/terminal/panel/ChangesTab.tsx` (the branch row, the scope menu, the totals, the layout toggle, the file and folder rows, with their class names) | Paradev `apps/desktop/.../WorkspaceSidebar/hooks/useChangesTab`, `.../WorkspaceSidebar/components/ChangesScopeControl`, `apps/desktop/src/renderer/routes/_authenticated/_dashboard/components/ChangedFileRow`, `ChangedFileFolderList` | MIT |
| `src/renderer/terminal/panel/marks.tsx` (the status square and the +/− counts, with their class names and colours) | Paradev `apps/desktop/src/renderer/routes/_authenticated/_dashboard/components/StatusIndicator`, `DiffStatText`, `ChangesStats` | MIT |
| `src/renderer/terminal/panel/paths.ts` (`splitPath`, `renameSourceLabel`, `groupFilesByFolder`, rewritten for our data) | Paradev `apps/desktop/src/renderer/lib/splitPath`, `.../_dashboard/components/ChangedFileRow`, `ChangedFileFolderList` | MIT |
| `src/renderer/terminal/panel/FilesTab.tsx` (the header row and its button) | Paradev `apps/desktop/.../WorkspaceSidebar/components/FilesTab` | MIT |
| `src/renderer/terminal/panel/file-tree.tsx` (the tree's options, its style variables and injected CSS, listing a folder when it is opened, finding the clicked row) | Paradev `apps/desktop/.../WorkspaceSidebar/components/FilesTab`, its `useFilesTabBridge` hook, `apps/desktop/src/renderer/lib/pierreTree` | MIT |
| `src/renderer/terminal/panel/tree-book.ts` (the shape of the bookkeeping: known paths, listed folders, a small set of folders to check on each tree change; the code is ours) | Paradev `useFilesTabBridge` | MIT |
| `src/renderer/terminal/panel/open-panes.ts` (preview panes: an unpinned pane is reused for the next file) | Paradev `apps/desktop/.../workspace/$workspaceId/utils/openChangesPaneInStore`, `openFileFromTree`, `isPreviewTab` in `components/RightPaneArea` | MIT |
| `src/renderer/terminal/pane-registry.tsx` (the diff and file pane definitions: the title in italics while a preview, a header click keeps the pane) | Paradev `apps/desktop/.../workspace/$workspaceId/hooks/usePaneRegistry` | MIT |
| `src/renderer/terminal/panel/DiffPane.tsx`, `FilePane.tsx`, `pane-parts.tsx` (the panes' layout, the placeholder for a state with nothing to draw, the pane title) | Paradev `apps/desktop/.../hooks/usePaneRegistry/components/DiffPane`, `FilePane` (its read view only), `DiffPlaceholder`, `FilePaneTabTitle` | MIT |
| `src/renderer/terminal/panel/code-surface.tsx` (the diff header's collapse button and file name) | Paradev `apps/desktop/src/renderer/screens/main/components/DiffFileCollapseButton`, `DiffFileHeaderName` | MIT |
| `src/renderer/terminal/panel/code-theme.ts` (the editor colours as a TextMate theme, the viewer's CSS variables, the header and separator CSS) | Paradev `packages/shared/src/themes/built-in/ember.ts`, `editor-theme.ts`, `apps/desktop/src/renderer/screens/main/components/WorkspaceView/utils/code-theme/diff-theme.ts`, `diff-viewer-style.ts`, `diff-render-options.ts` | MIT |

Not taken from Paradev: its cloud auth, host-service server, updater,
Sentry/analytics code, and its built-in agent presets (they launch agents with
every permission check turned off; ours launch plain `claude` and `codex`).
Nor its other brand and agent icons, its
`ai-elements` components, or any other file of `packages/ui`. From the right
panel: not its Review tab, its file editor, its commit, stage and discard
actions, its file watcher, or the two patches it applies to `@pierre/diffs`
and `@pierre/trees` (see below).

## FounderOS-2.0 (Apache License 2.0)

Source: this repository's `desktop/` (FounderOS 2.0). The full
license text is in [`licenses/APACHE-2.0.txt`](licenses/APACHE-2.0.txt). The
adapted files carry a notice that they were changed, as section 4(b) asks.

Attribution notices from its `NOTICE` file that pertain to the adapted files:

```
BusinessOS
Copyright 2026 MIOSA LLC and BusinessOS contributors

FounderOS 2.0 is a modified version of BusinessOS. FounderOS modifications
copyright the FounderOS authors.
```

## Paradev (MIT License)

Source: https://github.com/ParadevAI/Paradev (Paradev, formerly Superset) at
commit `e86e70da08371117f60b353b7523478643d384f8` (2026-12-10) for the vendored
directory and everything in TERMINAL's screen; the earlier files
(`src/main/pty/*`, `key-translations.ts`) were adapted from an earlier
checkout of the same repository. Full text, also in
[`licenses/MIT-Paradev.txt`](licenses/MIT-Paradev.txt):

```
MIT License

Copyright (c) 2025-2026 Superset Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Bundled at build time

- **JetBrains Mono** (via `@fontsource/jetbrains-mono`): SIL Open Font License
  1.1, Copyright 2020 The JetBrains Mono Project Authors. The build bundles its
  font files into the renderer; the license is in
  [`licenses/OFL-1.1-JetBrains-Mono.txt`](licenses/OFL-1.1-JetBrains-Mono.txt).
- **react-markdown 10.1.0 and remark-gfm 4.0.1** (both MIT, Copyright Espen
  Hovlandsdal and Titus Wormer respectively), which render the chat's
  Markdown, together with the unified, remark, rehype, micromark, mdast, hast
  and vfile packages they depend on: 97 packages in all, every one MIT except
  `@ungap/structured-clone` (ISC). The build bundles them into the renderer.
- **What Paradev's pane engine and UI kit need**, at the versions Paradev
  pins. The build bundles them into the renderer:

  | Package | Version | License |
  | --- | --- | --- |
  | `react`, `react-dom` (up from 18.3.1; the engine needs React 19) | 19.3.0 | MIT |
  | `zustand` (the pane store) | 5.0.12 | MIT |
  | `react-dnd`, `react-dnd-html5-backend` (dragging tabs and panes) | 16.0.1 | MIT |
  | `react-resizable-panels` (split panes, the three regions) | 3.0.6 | MIT |
  | `@radix-ui/react-context-menu` | 2.2.16 | MIT |
  | `@radix-ui/react-dropdown-menu` | 2.1.16 | MIT |
  | `@radix-ui/react-tooltip` | 1.2.8 | MIT |
  | `@radix-ui/react-slot` | 1.2.4 | MIT |
  | `lucide-react` (icons) | 0.563.0 | ISC |
  | `class-variance-authority` | 0.7.1 | Apache-2.0 |
  | `tailwind-merge` | 3.5.0 | MIT |
  | `clsx` | 2.1.1 | MIT |

  They bring 50 more lockfile entries with them (the other `@radix-ui/*` and
  `@floating-ui/*` packages, `dnd-core`, `redux`, `react-remove-scroll` and
  small helpers), every one MIT except `hoist-non-react-statics`
  (BSD-3-Clause).
- **@pierre/diffs 1.6.2 and @pierre/trees 1.0.0-beta.6** (both Apache-2.0,
  Copyright 2025 Pierre Computer Company), the libraries Paradev draws its
  diffs, file views and file tree with, at the versions Paradev pins. They are
  used as published, unmodified; the license text is in
  [`licenses/APACHE-2.0.txt`](licenses/APACHE-2.0.txt). The build puts them in
  chunks of the renderer that are fetched the first time a diff, a file or the
  file tree is shown. They bring 25 more lockfile entries with them:

  | Package | Version | License |
  | --- | --- | --- |
  | `@pierre/highlights` | 0.3.0 | Apache-2.0 |
  | `@pierre/theme` | 2.0.0 | Apache-2.0 |
  | `@pierre/theming` | 1.0.2 (and 1.0.0 under `@pierre/trees`) | Apache-2.0 |
  | `shiki`, `@shikijs/core`, `@shikijs/engine-javascript`, `@shikijs/engine-oniguruma`, `@shikijs/langs`, `@shikijs/primitive`, `@shikijs/themes`, `@shikijs/types` (syntax highlighting) | 4.6.1 | MIT |
  | `@shikijs/vscode-textmate` | 10.1.0 | MIT |
  | `diff` | 9.0.0 | BSD-3-Clause |
  | `preact` (the tree's own renderer) | 11.0.0-beta.0 | MIT |
  | `preact-render-to-string` | 6.6.5 | MIT |
  | `hast-util-to-html` | 9.0.5 (and 9.0.7 under `@shikijs/core`) | MIT |
  | `lru_map` | 0.4.1 | MIT |
  | `oniguruma-to-es`, `oniguruma-parser`, `regex`, `regex-recursion`, `regex-utilities`, `html-void-elements` | 4.3.6, 0.12.2, 6.1.0, 6.0.2, 2.3.0, 3.0.0 | MIT |

  Shiki's chunks carry its bundled TextMate grammars and themes (from the
  `tm-grammars` and `tm-themes` projects), each under the license its own
  author gave it, as those projects list them.

  Three of the Pierre packages ship a `NOTICE` file. Readable copies are kept
  here, as section 4(d) of the license asks:
  [`licenses/NOTICE-pierre-trees.md`](licenses/NOTICE-pierre-trees.md) (code
  derived from `@headless-tree/core`, MIT, Copyright (c) 2023 Lukas Bach),
  [`licenses/NOTICE-pierre-theme.md`](licenses/NOTICE-pierre-theme.md) (built
  on GitHub's Visual Studio Code theme, MIT, Copyright (c) 2020 Primer) and
  [`licenses/NOTICE-pierre-highlights.md`](licenses/NOTICE-pierre-highlights.md)
  (the community themes that package bundles, with their sources and
  licenses).

  Two of these are built into chunks the app never fetches: `@pierre/highlights`
  (a WebAssembly highlighter) and Shiki's Oniguruma engine (WebAssembly too).
  The app highlights with Shiki's JavaScript engine on the page's own thread,
  with no worker; the renderer's Content-Security-Policy allows no
  WebAssembly, and was not changed for these libraries.
- **Tailwind CSS 4.2.2** (`tailwindcss`, `@tailwindcss/vite`,
  `@tailwindcss/node`; MIT, Copyright Tailwind Labs, Inc.) and
  **tw-animate-css 1.4.0** (MIT) are build tools, but the stylesheet they
  produce carries Tailwind's own CSS into the renderer: its reset
  (`preflight.css`, kept inside the `.paradev` scope), its theme variables and
  the utility classes Paradev's files use, plus tw-animate-css's animations.
  Their compiler, `lightningcss` (MPL-2.0), runs at build time only and is not
  bundled.
- npm dependencies (Electron, React, xterm.js, node-pty, zod, the packages
  above and the build tools) are used as published under their own licenses,
  found in `node_modules/<package>/LICENSE`. A packaged `.app` will need their
  notices collected too (phase 2, see `docs/desktop-app.md`).
