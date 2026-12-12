import { describe, expect, it } from 'vitest';
import { swAllowed, type SwEnv } from './register';

// W14-16: the service worker registers only on https or http://127.0.0.1,
// only in a production build, and never in Electron (window.fos).
const env = (o: Partial<SwEnv>): SwEnv => ({ protocol: 'https:', hostname: 'mac.tailnet.ts.net', inElectron: false, supported: true, production: true, ...o });

describe('swAllowed', () => {
  it('https and 127.0.0.1', () => {
    expect(swAllowed(env({}))).toBe(true);
    expect(swAllowed(env({ protocol: 'http:', hostname: '127.0.0.1' }))).toBe(true);
  });
  it('never plain http elsewhere, in Electron, in dev, or without support', () => {
    expect(swAllowed(env({ protocol: 'http:', hostname: '192.168.1.4' }))).toBe(false);
    expect(swAllowed(env({ protocol: 'http:', hostname: 'localhost' }))).toBe(false);
    expect(swAllowed(env({ protocol: 'app:', hostname: 'localhost' }))).toBe(false);
    expect(swAllowed(env({ inElectron: true }))).toBe(false);
    expect(swAllowed(env({ production: false }))).toBe(false);
    expect(swAllowed(env({ supported: false }))).toBe(false);
  });
});
