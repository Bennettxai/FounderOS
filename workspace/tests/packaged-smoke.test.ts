/**
 * Opt-in: the smoke run against the PACKAGED app (`npm run smoke:packaged`
 * packages first, then runs this). It proves what `npm run smoke` cannot: the
 * bundle carries node-pty and its spawn-helper, so a terminal opens in
 * FounderOS.app the same as in the dev tree. Off by default because it needs
 * `npm run package` output and opens a (never focused) window.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { packagedBinary, packageOutDir } from '../scripts/package-native';
import { SMOKE_CHAT_RECORDING_ENV } from '../src/main/chat/wiring';

const RUN = process.env.FOUNDEROS_WORKSPACE_PACKAGED === '1';
const DESKTOP = join(__dirname, '..');

type Exit = { code: number | null; timedOut: boolean; output: string };

/** Run to exit, or kill the whole process group at the deadline (a crashed Electron can sit on a dialog). */
function run(file: string, args: string[], timeoutMs: number, env: Record<string, string> = {}): Promise<Exit> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: DESKTOP,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    });
    let output = '';
    let timedOut = false;
    const collect = (chunk: Buffer) => {
      output = (output + chunk.toString('utf8')).slice(-20_000);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, output });
    });
  });
}

describe.skipIf(!RUN)('the packaged app', () => {
  const { app, binary } = packagedBinary({
    outDir: packageOutDir(DESKTOP, process.env),
    name: 'FounderOS Workspace',
    platform: process.platform,
    arch: process.arch,
  });

  test.skipIf(process.platform !== 'darwin')('ships the FounderOS icon for macOS and the running Dock tile', () => {
    const contents = join(app, 'Contents');
    const icon = execFileSync('plutil', ['-extract', 'CFBundleIconFile', 'raw', join(contents, 'Info.plist')], { encoding: 'utf8' }).trim();
    expect(icon).not.toBe('electron.icns');
    for (const [file, asset] of [[icon, 'icon.icns'], ['icon.png', 'icon.png']] as const) {
      const bundled = readFileSync(join(contents, 'Resources', file));
      expect(bundled.equals(readFileSync(join(DESKTOP, 'assets', asset))), file).toBe(true);
    }
  });

  test.skipIf(process.platform !== 'darwin')('seals the final Mac app including the new icon and native helpers', () => {
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  });

  test('carries node-pty outside app.asar, helper included', () => {
    expect(existsSync(binary), `${binary} is missing; run npm run package first`).toBe(true);
    const resources = process.platform === 'darwin' ? join(app, 'Contents', 'Resources') : join(app, 'resources');
    const pty = join(resources, 'app.asar.unpacked', 'node_modules', 'node-pty');
    expect(existsSync(join(pty, 'build', 'Release', 'pty.node'))).toBe(true);
    expect(existsSync(join(pty, 'build', 'Release', 'spawn-helper'))).toBe(true);
    expect(existsSync(join(pty, 'prebuilds'))).toBe(false);
  });

  test('passes the smoke run: all six tabs, the chat, a real shell', async () => {
    const dir = join(DESKTOP, 'smoke-packaged');
    // The app carries no test data: point its smoke chat at the source tree's recording.
    const exit = await run(binary, [`--smoke=${dir}`, '--live-machines'], 120_000, {
      [SMOKE_CHAT_RECORDING_ENV]: join(DESKTOP, 'tests', 'fixtures', 'chat-stream-partial.jsonl'),
    });
    expect(exit.timedOut, `the packaged app did not exit; last output:\n${exit.output}`).toBe(false);
    const summary = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')) as {
      ok: boolean;
      steps: { name: string; ok: boolean; error: string | null }[];
    };
    expect(summary.steps.filter((s) => !s.ok).map((s) => `${s.name}: ${s.error}`)).toEqual([]);
    expect(summary.ok).toBe(true);
    for (const view of ['agents', 'branches', 'memory', 'atlas', 'atlas-section', 'atlas-topic', 'atlas-conductor',
      'memory-bases', 'memory-folders', 'memory-sheets', 'memory-list', 'studio', 'board', 'computers', 'live', 'mac-vms', 'social', 'apps-palette']) {
      expect(existsSync(join(dir, view + '.png'))).toBe(true);
    }
    expect(exit.code).toBe(0);
  }, 150_000);
});
