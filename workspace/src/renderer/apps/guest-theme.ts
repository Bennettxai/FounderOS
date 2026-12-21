import { HIDE_OS_SIDEBAR_CSS, OS_MARK_SELECTOR } from '../../shared/guest-chrome';
import { appearance, appearanceTokens } from '../shell/appearance';

// Keep the wallpaper in the desktop. The embedded page gets only CSS colors
// and levels, so its own data-theme and saved web preference stay untouched.
export function guestThemeCss(tokens: ReturnType<typeof appearanceTokens>) {
  const { light, ground, accent, dashboardBlue, ink, muted, dim, transparency, tint } = tokens;
  if (![ground, accent, dashboardBlue, ink, muted, dim].every(c => typeof c === 'string' && /^#[\da-f]{6}$/i.test(c)) ||
      ![transparency, tint].every(n => Number.isFinite(n) && n >= 0 && n <= 100)) {
    throw new Error('Invalid desktop palette');
  }
  const toggle = 'button[aria-label="Choose a theme"]';
  return `${HIDE_OS_SIDEBAR_CSS}
.relative:has(> ${toggle}), ${toggle} { display: none !important; }
html, body { background: transparent !important; }
html:root[data-theme] ${OS_MARK_SELECTOR} { filter: ${light ? 'invert(1)' : 'none'} !important; }
.mark-adaptive { filter: brightness(0) invert(${light ? 0 : 1}) !important; }
:root, .os-glass, .gbrain-mono {
  color-scheme: ${light ? 'light' : 'dark'} !important;
  --dashboard-blue: ${dashboardBlue} !important;
  --desktop-accent: ${accent} !important;
  --bg: ${ground} !important;
  --bg-2: color-mix(in srgb, var(--bg) 96%, var(--desktop-accent)) !important;
  --surface: var(--bg-2) !important;
  --surface-2: color-mix(in srgb, var(--bg) 92%, var(--text)) !important;
  --surface2: var(--surface-2) !important;
  --surface-3: color-mix(in srgb, var(--bg) 87%, var(--text)) !important;
  --text: ${ink} !important;
  --text-2: ${muted} !important;
  --text-3: ${dim} !important;
  --muted: var(--text-2) !important;
  --dim: var(--text-3) !important;
  --accent: var(--desktop-accent) !important;
  --accent-ink: ${light ? '#ffffff' : '#000000'} !important;
  --accent-2: color-mix(in srgb, var(--accent) 75%, var(--text)) !important;
  --accent-soft: color-mix(in srgb, var(--accent) 10%, transparent) !important;
  --accent-line: color-mix(in srgb, var(--accent) 32%, transparent) !important;
  --border: color-mix(in srgb, var(--text) 16%, transparent) !important;
  --border-strong: color-mix(in srgb, var(--text) 28%, transparent) !important;
  --hairline: var(--border) !important;
  --glow: none !important;
  --grid: transparent !important;
  --insight-base: color-mix(in srgb, #14151a ${95 - 0.3 * transparency}%, transparent) !important;
  --ok: ${light ? '#147842' : '#48d98b'} !important;
  --warn: ${light ? '#935800' : '#ffc25b'} !important;
  --err: ${light ? '#b32639' : '#ff737b'} !important;
  --brain-1: var(--accent) !important;
  --brain-2: var(--text-2) !important;
  --brain-3: var(--text-3) !important;
  --funnel-hot: var(--dashboard-blue) !important;
  --funnel-warm: var(--warn) !important;
  --funnel-cold: var(--dim) !important;
  --funnel-s0: var(--text) !important;
  --funnel-s1: var(--accent-2) !important;
  --funnel-s2: var(--accent) !important;
  --funnel-s3: var(--muted) !important;
  --funnel-s4: var(--dashboard-blue) !important;
  --funnel-s5: var(--dim) !important;
  --funnel-s6: var(--border-strong) !important;
}
.os-shell { background-color: color-mix(in srgb, var(--accent-ink) ${tint}%, transparent) !important; }
.os-glass, .fos-glass {
  --fos-solid: var(--bg-2) !important;
  --fos-float: color-mix(in srgb, var(--fos-solid) ${90 - 0.7 * transparency}%, transparent) !important;
  --fos-well: color-mix(in srgb, var(--text) 5%, transparent) !important;
  --fos-fill: color-mix(in srgb, var(--text) 8%, transparent) !important;
  --fos-line: var(--border) !important;
  --fos-glow: var(--accent-line) !important;
  --fos-face: inset 0 0 0 1px var(--fos-line), inset 0 1px 0 var(--fos-fill) !important;
  --desktop-panel: color-mix(in srgb, var(--fos-float) 52%, var(--fos-fill)) !important;
  --desktop-light: linear-gradient(145deg, var(--accent-soft), transparent 52%) !important;
}
.os-glass :is(.os-slab, .bd-stage) {
  background-color: var(--fos-well) !important;
  box-shadow: var(--fos-face) !important;
}
.os-shell > .sticky {
  background-color: var(--desktop-panel) !important;
  border-color: var(--fos-line) !important;
  box-shadow: none !important;
}
/* The desktop already blurs the wallpaper. A filter on the slab would
   also make its fixed menus scroll with the page. */
.os-glass .os-slab :is(.rise.bg-os-surface, .rounded-tile.bg-os-surface, .rounded-lg-t.bg-os-surface, [data-part="card"]),
.os-glass :is(.rise-card, .bd-card, .tb-card).bg-os-surface {
  background-color: var(--desktop-panel) !important;
  background-image: var(--desktop-light) !important;
  border-radius: var(--fos-r-card) !important;
  border-color: transparent !important;
  box-shadow: var(--fos-face) !important;
}
.os-glass .rise-card div.border-os-border:is(.bg-os-bg, .bg-os-surface):not(.absolute, .fixed, .sticky),
.os-glass .rounded-tile[data-spot] .kbd {
  background-color: var(--fos-well) !important;
}
.os-glass .pressable:hover {
  box-shadow: inset 0 0 0 1px var(--fos-glow) !important;
}
.os-glass .pressable.is-row:hover { background-color: var(--fos-fill) !important; }

/* AdPilot paints a solid base below its dot grid. Keep its local red accent. */
.os-glass [data-adpilot] > .absolute[aria-hidden]:first-child { background: transparent !important; }
.os-glass [data-adpilot] :is(.ap-panel, .ap-frost, .ap-chip) {
  background: linear-gradient(145deg, var(--accent-soft), transparent 52%), var(--fos-float) !important;
  box-shadow: var(--fos-face) !important;
}

/* The command palette floats over moving content, including at high transparency. */
.os-glass .fixed.inset-0:has(> .rounded-tile[data-spot]) {
  background-color: color-mix(in srgb, var(--bg) 26%, transparent) !important;
}
.os-glass .rounded-tile[data-spot] {
  background-color: color-mix(in srgb, var(--fos-float) 70%, var(--fos-solid)) !important;
  background-image: var(--desktop-light) !important;
  backdrop-filter: blur(28px) saturate(150%) !important;
  border-color: transparent !important;
  box-shadow: var(--fos-face), 0 12px 32px -18px rgb(0 0 0 / .28) !important;
}
.os-glass .rounded-tile[data-spot] .is-row { border-radius: var(--fos-r-input) !important; }
.os-glass .rounded-tile[data-spot] :is(.bg-os-surface2, .is-row:hover, button.bg-os-text) {
  background-color: var(--accent-soft) !important;
  border-color: var(--accent-line) !important;
  color: var(--text) !important;
}
/* Optimal Engine also declares its own graph palette in the fullscreen portal. */
:root, .gbrain-mono {
  --kg-tool: var(--dim) !important;
  --kg-person: var(--muted) !important;
  --kg-employee: var(--text) !important;
  --kg-mem: var(--accent) !important;
  --kg-synapse: var(--accent-2) !important;
  --kg-c-fafafa: var(--text) !important;
  ${['ef4444', 'f59e0b', '22c55e', '3b82f6', '14b8a6', 'a855f7'].map((id, i) =>
    `--kg-c-${id}: color-mix(in srgb, var(--text) ${100 - i * 10}%, var(--bg)) !important;`).join('\n  ')}
}
@media (prefers-reduced-transparency: reduce) {
  body { background: var(--bg) !important; }
  .os-glass { --insight-base: #14151a !important; }
  .os-shell > .sticky, .os-glass .rounded-tile[data-spot] { backdrop-filter: none !important; }
  .os-glass, .fos-glass {
    --fos-float: var(--fos-solid) !important;
    --fos-well: var(--surface-2) !important;
    --fos-fill: var(--surface-3) !important;
  }
}`;
}

// A full navigation loses all sheets. Apply before revealing each new page,
// then replace its sheet in place, even if two slider changes finish out of order.
export function followGuestTheme(guest: Pick<Electron.WebviewTag, 'insertCSS' | 'removeInsertedCSS'>) {
  let revision = 0;
  let applied: { revision: number; key: string } | undefined;
  const apply = async () => {
    const current = ++revision;
    const next = await guest.insertCSS(guestThemeCss(appearanceTokens()));
    const late = applied && current < applied.revision;
    const remove = late ? next : applied?.key;
    if (!late) applied = { revision: current, key: next };
    if (remove && remove !== applied?.key) await guest.removeInsertedCSS(remove).catch(() => undefined);
  };
  const dispose = appearance.subscribe(() => {
    if (revision) void apply().catch(() => undefined); // Navigation may have discarded the guest.
  });
  return { apply, dispose };
}
