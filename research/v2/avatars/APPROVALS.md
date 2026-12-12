# Agent avatars: the sheet for Brody (W05-19)

The sheet shows all twelve characters in all eight states, in the still pose each state holds under reduced motion. Below that, each character appears in all five palettes, wearing each accessory it fits. It comes in both modes. The sheet is evidence, not a gate. W05 §8 risk 1 asks that it reach Brody before the other screens (W05-15) swap the avatars in.

Regenerate it with `node scripts/fos/avatars/sheet.mjs`. That runs a production Vite build of `scripts/fos/avatars/sheet/` and captures it headless.

| Date | Sheet | Catalog | Status | Notes |
|---|---|---|---|---|
| 2026-11-24 | `sheet-dark.png`, `sheet-light.png` | version 1 | Waiting on Brody | 12 characters, 5 palettes (kit `--g-cat-7` to `--g-cat-11`), 5 accessories. The motion (breathe, blink, talk, work, wait, sleep) shows only in the app: open `/agents` or the picker's preview. |
