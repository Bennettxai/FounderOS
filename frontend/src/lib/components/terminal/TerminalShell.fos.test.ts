// FounderOS W13-07: outside the FounderOS app's desktop window (a browser tab,
// a phone), the desktop's Terminal links to Compute and opens no socket.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import TerminalShell from './TerminalShell.svelte';

const config = {
	fontFamily: 'monospace',
	fontSize: 13,
	cursorBlink: false,
	cursorStyle: 'block',
	theme: 'dark'
} as never;

describe('TerminalShell in a browser tab', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		Reflect.deleteProperty(window, 'electron');
	});

	it('browser terminal links to compute', () => {
		Reflect.deleteProperty(window, 'electron');
		const sockets: string[] = [];
		vi.stubGlobal(
			'WebSocket',
			class {
				constructor(url: string) {
					sockets.push(url);
				}
			}
		);
		const fetchSpy = vi.fn();
		vi.stubGlobal('fetch', fetchSpy);

		render(TerminalShell, { props: { paneId: 'p1', config } });

		expect(screen.getByText('This terminal runs in Compute.')).toBeInTheDocument();
		const link = screen.getByRole('link', { name: 'Open Compute' });
		expect(link.getAttribute('href')).toMatch(/\/compute$/);
		expect(link.getAttribute('rel')).toContain('noopener');
		expect(sockets).toEqual([]);
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});
