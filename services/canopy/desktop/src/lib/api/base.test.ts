// FounderOS patch (a), W13-22: one relative API base and one socket base.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import config from '../../../svelte.config.js';
import {
  API_BASE,
  absoluteApiUrl,
  appPath,
  BASE_PATH,
  phoenixSocketUrl,
  socketUrl,
  WS_BASE,
  withBase,
} from './base.js';
import { API_BASE as CLIENT_API_BASE } from './client.js';

const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('FounderOS bases', () => {
  it('serves under /canopy and matches kit.paths.base', () => {
    expect(BASE_PATH).toBe('/canopy');
    expect(config.kit?.paths?.base).toBe(BASE_PATH);
  });

  it('has one relative API base and one socket base', () => {
    expect(API_BASE).toBe('/canopy/api/v1');
    expect(WS_BASE).toBe('/canopy/socket');
    expect(CLIENT_API_BASE).toBe(API_BASE);
  });

  it('derives the socket from the page origin and scheme', () => {
    expect(socketUrl({ protocol: 'http:', host: '127.0.0.1:8801' })).toBe(
      'ws://127.0.0.1:8801/canopy/socket/websocket'
    );
    expect(socketUrl({ protocol: 'https:', host: 'fos.example' })).toBe(
      'wss://fos.example/canopy/socket/websocket'
    );
    expect(phoenixSocketUrl({ protocol: 'http:', host: '127.0.0.1:8801' })).toBe(
      'ws://127.0.0.1:8801/canopy/socket/websocket?vsn=2.0.0'
    );
  });

  it('builds absolute API URLs on the page origin', () => {
    const u = absoluteApiUrl('/sessions/abc/events', {
      protocol: 'http:',
      host: '127.0.0.1:8801',
      origin: 'http://127.0.0.1:8801',
    });
    expect(u.toString()).toBe('http://127.0.0.1:8801/canopy/api/v1/sessions/abc/events');
  });

  it('prefixes root-absolute app paths once', () => {
    expect(withBase('/sessions/1')).toBe('/canopy/sessions/1');
    expect(withBase('/')).toBe('/canopy/');
    expect(withBase('/canopy/sessions')).toBe('/canopy/sessions');
    expect(withBase('/canopy')).toBe('/canopy');
    expect(withBase('/canopyx')).toBe('/canopy/canopyx');
    expect(withBase('https://example.com/x')).toBe('https://example.com/x');
    expect(withBase('//evil.example/x')).toBe('//evil.example/x');
    expect(withBase('relative')).toBe('relative');
    expect(appPath('/canopy/sessions')).toBe('/sessions');
    expect(appPath('/canopy')).toBe('/');
    expect(appPath('/sessions')).toBe('/sessions');
  });

  it('leaves no hardcoded backend address in the source', () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|js|svelte)$/.test(name) && !/\.test\.ts$/.test(name)) {
          if (/localhost:9190|127\.0\.0\.1:9190/.test(readFileSync(p, 'utf8'))) hits.push(p);
        }
      }
    };
    walk(srcDir);
    expect(hits).toEqual([]);
  });
});
