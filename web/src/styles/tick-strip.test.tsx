import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { TickStrip } from '@/components/ui/tick-strip';

it('uses the first chart color for completed runs and keeps error and warning cues', () => {
  render(<TickStrip label="Run history" runs={['ok', 'failed', 'running', 'missing']} />);
  const css = readFileSync(join(__dirname, 'workspace.css'), 'utf8');
  expect(screen.getByRole('img').getAttribute('aria-label')).toBe('Run history: 1 ok, 1 failed, 1 running');
  expect(css).toMatch(/\[data-slot='tick-strip'\]\s*\{\s*--g-ok: var\(--chart-1\);\s*\}/);
  for (const [label, color] of Object.entries({ ok: 'bg-g-ok', failed: 'bg-g-err', running: 'bg-g-warn', 'no run': 'bg-g-track' })) {
    expect(screen.getByTitle(label).firstElementChild?.classList.contains(color)).toBe(true);
  }
});
