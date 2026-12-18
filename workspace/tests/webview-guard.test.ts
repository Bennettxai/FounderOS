import { describe, expect, test } from 'vitest';
import { APPS_PARTITION } from '../src/shared/apps';
import { checkWebviewAttach, lockDownWebPreferences } from '../src/main/webview-guard';

const BASE = 'https://mini.test:8443';

describe('checkWebviewAttach: which <webview> may attach', () => {
  test('a FounderOS page in the persistent partition', () => {
    expect(APPS_PARTITION).toBe('persist:founderos');
    expect(checkWebviewAttach({ src: `${BASE}/finances`, partition: APPS_PARTITION }, BASE)).toEqual({ ok: true });
  });

  test('not in another partition, or none', () => {
    expect(checkWebviewAttach({ src: `${BASE}/`, partition: 'persist:other' }, BASE).ok).toBe(false);
    expect(checkWebviewAttach({ src: `${BASE}/` }, BASE).ok).toBe(false);
  });

  test('not pointed anywhere but FounderOS', () => {
    expect(checkWebviewAttach({ src: 'https://evil.test/', partition: APPS_PARTITION }, BASE).ok).toBe(false);
    expect(checkWebviewAttach({ src: 'file:///etc/hosts', partition: APPS_PARTITION }, BASE).ok).toBe(false);
    expect(checkWebviewAttach({ partition: APPS_PARTITION }, BASE).ok).toBe(false);
  });
});

describe('lockDownWebPreferences', () => {
  test('strips any preload and forces the sandbox on', () => {
    const prefs: Record<string, unknown> = {
      preload: '/tmp/evil.js',
      preloadURL: 'file:///tmp/evil.js',
      nodeIntegration: true,
      nodeIntegrationInSubFrames: true,
      contextIsolation: false,
      sandbox: false,
      webSecurity: false,
      allowRunningInsecureContent: true,
    };
    lockDownWebPreferences(prefs);
    expect(prefs).toEqual({
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
    });
  });
});
