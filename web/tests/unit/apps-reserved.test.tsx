import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RESERVED_ROWS } from '@/modules/apps/drawer-model';
import { RESERVED_LINES, ReservedBody, UserModuleReserved, WhatsAppReserved } from '@/modules/apps/reserved';

/**
 * P-22 (P-apps.md §9, D52): the reserved kinds' bodies say "Not available
 * yet" with one plain line, offer no action and make no request.
 */
describe('P-22: reserved kinds', () => {
  const fetchSpy = vi.fn(async () => Response.json({}));
  let realFetch: typeof fetch;
  beforeEach(() => {
    realFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    fetchSpy.mockClear();
  });
  afterEach(() => {
    cleanup();
    globalThis.fetch = realFetch;
  });

  for (const [kind, Body] of [
    ['whatsapp', WhatsAppReserved],
    ['user_module', UserModuleReserved],
  ] as const) {
    it(`${kind}: "Not available yet", one line, no control, no request`, () => {
      const win = { id: 'w1', kind, ref: null, title: 'x', props: {} };
      const { container } = render(<Body win={win} />);
      expect(screen.getByText('Not available yet')).toBeTruthy();
      expect(screen.getByText(RESERVED_LINES[kind])).toBeTruthy();
      expect(container.querySelectorAll('button, a, input, [role="button"]')).toHaveLength(0);
      fireEvent.click(container.firstElementChild!);
      fireEvent.pointerEnter(container.firstElementChild!);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  }

  it('the WhatsApp line is the spec text', () => {
    render(<ReservedBody kind="whatsapp" />);
    expect(screen.getByText('WhatsApp chats in a window are being researched.')).toBeTruthy();
  });

  it('the drawer lists both under Coming later, disabled', () => {
    expect(RESERVED_ROWS.map((r) => [r.id, r.group, r.state, r.href, r.windows.length])).toEqual([
      ['whatsapp', 'Coming later', 'reserved', null, 0],
      ['user_module', 'Coming later', 'reserved', null, 0],
    ]);
  });
});
