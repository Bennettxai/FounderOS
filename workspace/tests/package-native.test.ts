import { describe, expect, test } from 'vitest';
import {
  isRuntimeFile,
  packagedBinary,
  RUNTIME_MODULES,
  PACKAGE_OUT_ENV,
  packageOutDir,
  SIGNING_IDENTITY,
  signingArgs,
  signingKeychain,
} from '../scripts/package-native';

describe('what a packaged app carries of node-pty', () => {
  test('node-pty is the only native module shipped', () => {
    expect(RUNTIME_MODULES).toEqual(['node-pty']);
  });

  test('keeps the JavaScript, the manifest and the two built binaries', () => {
    for (const file of [
      'package.json',
      'LICENSE',
      'lib/index.js',
      'lib/unixTerminal.js',
      'lib/shared/conout.js',
      'build/Release/pty.node',
      'build/Release/spawn-helper',
    ]) {
      expect(isRuntimeFile(file), file).toBe(true);
    }
  });

  test('leaves out sources, other platforms, build leftovers and tests', () => {
    for (const file of [
      'binding.gyp',
      'README.md',
      'src/unix/pty.cc',
      'deps/winpty/src/agent/Agent.cc',
      'third_party/conpty/1.23/win10-x64/conpty.dll',
      'prebuilds/darwin-arm64/pty.node',
      'prebuilds/win32-x64/pty.node',
      'node-addon-api/napi.h',
      'scripts/prebuild.js',
      'typings/node-pty.d.ts',
      'build/Makefile',
      'build/Release/obj.target/pty/src/unix/pty.o',
      'build/Release/node-addon-api/nothing.a',
      'build/Release/.deps/Release/pty.node.d',
      'lib/unixTerminal.test.js',
      'lib/index.js.map',
      'lib/index.d.ts',
    ]) {
      expect(isRuntimeFile(file), file).toBe(false);
    }
  });

  test('Windows separators are read the same way', () => {
    expect(isRuntimeFile('build\\Release\\pty.node')).toBe(true);
    expect(isRuntimeFile('prebuilds\\win32-x64\\pty.node')).toBe(false);
  });
});

describe('where the packaged app is', () => {
  test('macOS: the binary inside the .app bundle', () => {
    expect(packagedBinary({ outDir: '/x/out', name: 'FounderOS', platform: 'darwin', arch: 'arm64' })).toEqual({
      app: '/x/out/FounderOS-darwin-arm64/FounderOS.app',
      binary: '/x/out/FounderOS-darwin-arm64/FounderOS.app/Contents/MacOS/FounderOS',
    });
  });

  test('Linux: the binary next to its resources', () => {
    expect(packagedBinary({ outDir: '/x/out', name: 'FounderOS', platform: 'linux', arch: 'x64' })).toEqual({
      app: '/x/out/FounderOS-linux-x64',
      binary: '/x/out/FounderOS-linux-x64/FounderOS',
    });
  });
});

describe('packageOutDir: where the packaged app is written', () => {
  test('desktop/out by default', () => {
    expect(packageOutDir('/repo/desktop', {})).toBe('/repo/desktop/out');
  });

  test('another folder when asked, so a check can package without touching an app that is open', () => {
    expect(packageOutDir('/repo/desktop', { [PACKAGE_OUT_ENV]: '/tmp/check/out' })).toBe('/tmp/check/out');
  });

  test('only an absolute path counts', () => {
    expect(packageOutDir('/repo/desktop', { [PACKAGE_OUT_ENV]: 'elsewhere' })).toBe('/repo/desktop/out');
    expect(packageOutDir('/repo/desktop', { [PACKAGE_OUT_ENV]: '' })).toBe('/repo/desktop/out');
  });
});

describe('how a local Mac build is signed', () => {
  const keychain = '/Users/someone/.founderos-workspace/signing/desktop-signing.keychain-db';

  test('the signing keychain lives in the home folder, outside the repository', () => {
    expect(signingKeychain('/Users/someone')).toBe(keychain);
  });

  test('with the local identity every build is the same app to macOS, so its permissions survive a rebuild', () => {
    expect(signingArgs(keychain, true)).toEqual(['--sign', SIGNING_IDENTITY, '--keychain', keychain, '--timestamp=none']);
  });

  test('a Mac without the identity still gets a working ad hoc build', () => {
    expect(signingArgs(keychain, false)).toEqual(['--sign', '-']);
  });
});
