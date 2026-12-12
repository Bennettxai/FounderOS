import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentAvatar, type AgentAvatarSize } from './agent-avatar';
import { CHARACTERS } from './catalog';
import { AVATAR_STATES } from './state';

/** W05-02: every character renders at every size; below 32 px no accessory and no mouth loop. */
const SIZES: AgentAvatarSize[] = ['xs', 'sm', 'md', 'lg', 'xl', 'preview'];
afterEach(cleanup);

describe('avatar render', () => {
  it.each(CHARACTERS.map((c) => [c.key, c.accessories[0]!] as const))('%s renders at every size', (key, accessory) => {
    for (const size of SIZES) {
      const { container, unmount } = render(<AgentAvatar agent={{ id: `id-${key}`, name: 'Ada', avatar: { character: key, palette: 'cat-8', accessory, chosen: true, catalog_version: 1 } }} size={size} />);
      const root = container.querySelector('[data-agent-avatar]')!;
      expect(root.getAttribute('data-agent-avatar')).toBe(key);
      expect(root.getAttribute('data-agent-id')).toBe(`id-${key}`);
      expect(root.getAttribute('data-slot')).toBe('avatar');
      expect(root.querySelector('svg.fav-svg')).not.toBeNull();
      expect(root.querySelectorAll('.fav-m')).toHaveLength(4);
      expect(root.querySelectorAll('.fav-eye')).toHaveLength(2);
      // Never initials: no fallback, no text.
      expect(root.querySelector('[data-slot="avatar-fallback"]')).toBeNull();
      expect(root.textContent).toBe('');
      const acc = root.querySelector(`.fav-acc[data-accessory="${accessory}"]`);
      if (size === 'xs') expect(acc).toBeNull();
      else expect(acc).not.toBeNull();
      unmount();
    }
  });

  it('maps the preview to the kit 2xl, 128 px (L-W05-1)', () => {
    const { container } = render(<AgentAvatar agent={{ id: 'a', name: 'Ada' }} size="preview" />);
    const root = container.querySelector('[data-agent-avatar]')!;
    expect(root.getAttribute('data-size')).toBe('2xl');
    expect(root.className).toContain('size-32');
    expect(root.getAttribute('data-avatar-size')).toBe('preview');
  });

  it('stops the mouth loop and the other extras below 32 px in CSS', () => {
    const css = readFileSync(resolve(__dirname, './avatars.css'), 'utf8');
    const xs = css.slice(css.indexOf("/* ── Size"), css.indexOf("/* ── Budget"));
    for (const part of ['.fav-m', '.fav-bob', '.fav-orbit', '.fav-hand-pulse', '.fav-z', '.fav-sway']) expect(xs).toContain(`.fav[data-size='xs'] ${part}`);
    expect(xs).toMatch(/animation:\s*none/);
    expect(xs).not.toContain('.fav-figure');
    expect(xs).not.toContain('.fav-eye');
  });

  it('names the agent and its state, or hides beside a printed name', () => {
    for (const s of AVATAR_STATES) {
      const { container, unmount } = render(<AgentAvatar agent={{ id: 'a', name: 'Ada' }} state={s} showStatus />);
      const root = container.querySelector('[data-agent-avatar]')!;
      expect(root.getAttribute('role')).toBe('img');
      expect(root.getAttribute('aria-label')).toMatch(/^Ada, /);
      expect(root.getAttribute('data-state')).toBe(s);
      expect(root.querySelector('[data-slot="avatar-status"]')?.getAttribute('aria-hidden')).toBe('true');
      unmount();
    }
    const { container } = render(<AgentAvatar agent={{ id: 'a', name: 'Ada' }} decorative />);
    const root = container.querySelector('[data-agent-avatar]')!;
    expect(root.getAttribute('aria-hidden')).toBe('true');
    expect(root.getAttribute('role')).toBeNull();
  });
});
