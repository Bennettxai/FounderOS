# FounderOS Glass (vendored)

The look of the FounderOS desktop workspace: the FounderOS glass component kit.

- **What:** 27 files of the kit `glassmorphic-components-founderos` v1.2.0
  (commit `e80c829`), copied unchanged from where FounderOS 2.0 installs it:
  this repository's `web/src/`.
- **Whose:** every file starts with
  `© 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.`
  The kit's registry says `"license": "UNLICENSED"`. The copies here are the
  same bytes as the files in `web/src/` and are under the same terms as there.
- **Rules:**
  - Keep each file's copyright line (the kit asks for this;
    `tests/paradev-aliases.test.ts` fails if one goes missing).
  - Do not edit these files. Overrides go in `src/renderer/glass.css`, after
    the kit's stylesheets, the way FounderOS does it in its `fos.css`.

## Files

`styles/glass-base.css` (tokens, grounds, accents, the glass recipes) and
`styles/glass-motion.css` (motion tokens and keyframes).

`lib/utils.ts`, `hooks/use-indicator.ts`, `hooks/use-reduced-motion.ts`.

`components/ui/`: `avatar`, `badge`, `blob`, `button`, `card`, `chip`, `dock`,
`dropdown-menu`, `empty`, `ground`, `message`, `message-scroller`, `orb`,
`pill-nav`, `popover`, `scroll-area`, `separator`, `spinner`, `suggestion`,
`toggle-group`, `tool`, `tooltip`.

Not taken: `ask`, `kbd` (and `error-line`, which only `ask` uses). They do not
pass this app's type-check (`noUncheckedIndexedAccess`), and the kit's files
are not edited to make them; the bar at the bottom of the Space has its own
field, written with the kit's classes.

The files import each other as `@/components/ui/<name>`, `@/lib/<name>` and
`@/hooks/<name>`; `scripts/paradev-aliases.ts` maps those names to this
directory for Vite, Vitest and TypeScript. They need `@base-ui/react`,
`class-variance-authority`, `clsx`, `tailwind-merge` and `lucide-react`.

To take more of the kit, copy the file from the same place, unchanged, add it
to the list above and to `THIRD_PARTY_NOTICES.md`, and update the count in
the test.
