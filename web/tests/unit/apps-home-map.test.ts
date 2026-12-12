import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SECTIONS } from '@/modules/home/api';
import { HOME_NON_SECTIONS, HOME_ORDER, HOME_SECTION_MAP, HOME_WIDGETS, sectionOf } from '@/modules/apps/widgets/map';

/**
 * P-21 (P-apps.md §8): no Home section is lost. Every SectionName maps to
 * exactly one of widget, tray, agents window, conductor, or dropped with a
 * reason, so a section added to Home can't vanish silently.
 */
describe('P-21: every Home section has one place on Work', () => {
  it('maps every SectionName, and nothing else', () => {
    expect(Object.keys(HOME_SECTION_MAP).sort()).toEqual([...SECTIONS].sort());
  });

  it('a section added to Home fails until it is mapped', () => {
    const withNew = [...SECTIONS, 'new_section'];
    expect(withNew.filter((s) => !(s in HOME_SECTION_MAP))).toEqual(['new_section']);
  });

  it('every place that is not a widget says why', () => {
    for (const [name, d] of Object.entries(HOME_SECTION_MAP)) {
      expect(['widget', 'tray', 'agents_window', 'conductor', 'dropped']).toContain(d.to);
      if (d.to !== 'widget') expect(d.reason.length, name).toBeGreaterThan(12);
    }
    for (const d of Object.values(HOME_NON_SECTIONS)) expect(d.reason.length).toBeGreaterThan(12);
    expect(HOME_SECTION_MAP.needs_you.to).toBe('tray');
    expect(['team', 'agents', 'agents_live'].map((s) => HOME_SECTION_MAP[s as 'team'].to)).toEqual(['agents_window', 'agents_window', 'agents_window']);
    expect(HOME_SECTION_MAP.quick_actions.to).toBe('conductor');
  });

  it('has the 12 widgets of §8 with their sizes, in Home order', () => {
    expect(HOME_WIDGETS).toHaveLength(12);
    expect(HOME_ORDER).toHaveLength(12);
    expect(new Set(HOME_ORDER).size).toBe(12);
    expect(HOME_WIDGETS.find((w) => w.key === 'home.spend')).toMatchObject({ title: 'Spend', default: { w: 360, h: 240 } });
    expect(HOME_WIDGETS.find((w) => w.key === 'home.usage')).toMatchObject({ title: 'Claude Code and Codex usage', default: { w: 420, h: 160 } });
    for (const w of HOME_WIDGETS) expect(sectionOf(w.key)).toBe(w.section);
    expect(sectionOf('home.team')).toBeNull();
    expect(sectionOf('canvas.activity')).toBeNull();
  });

  it('agrees with home.json: the same 12 widgets, titles and default sizes', () => {
    const home = JSON.parse(readFileSync(join(__dirname, '../../../desktop/backend-go/internal/founderos/modules/manifests/home.json'), 'utf8')) as { widgets: { id: string; title: string; default: { w: number; h: number } }[] };
    const fromManifest = home.widgets.map((w) => ({ key: w.id, title: w.title, default: w.default })).sort((a, b) => a.key.localeCompare(b.key));
    const fromMap = HOME_WIDGETS.map((w) => ({ key: w.key, title: w.title, default: w.default })).sort((a, b) => a.key.localeCompare(b.key));
    expect(fromMap).toEqual(fromManifest);
  });
});
