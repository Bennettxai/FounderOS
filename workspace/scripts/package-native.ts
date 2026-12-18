/**
 * Packaging helpers for forge.config.ts and scripts/smoke-packaged.mjs.
 *
 * Electron Forge's Vite plugin packages only `.vite/` and package.json, so a
 * module the main bundle leaves external (node-pty, native) is missing from
 * the packaged app unless it is copied in. This copies just what node-pty
 * needs at runtime: its JavaScript and the two binaries `npm install` built
 * for Electron (pty.node and spawn-helper), about 1 MB of its 63 MB.
 *
 * The copy-into-the-package approach follows FounderOS-2.0's
 * desktop/forge.config.ts (Apache-2.0, see THIRD_PARTY_NOTICES.md); the file
 * filter and the checks are new.
 */
import fs from 'node:fs';
import path from 'node:path';

/** Modules the main bundle loads from node_modules at runtime. */
export const RUNTIME_MODULES = ['node-pty'] as const;

const BUILT_BINARIES = new Set(['build/Release/pty.node', 'build/Release/spawn-helper']);

/** Whether a file inside node_modules/node-pty (relative path) ships in the app. */
export function isRuntimeFile(relative: string): boolean {
  const p = relative.split(path.win32.sep).join('/');
  if (p === 'package.json' || p === 'LICENSE') return true;
  if (BUILT_BINARIES.has(p)) return true;
  return p.startsWith('lib/') && p.endsWith('.js') && !p.endsWith('.test.js');
}

function walk(dir: string, base = dir): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full, base);
    return entry.isFile() ? [path.relative(base, full)] : [];
  });
}

/**
 * Copy the runtime files of every RUNTIME_MODULES entry from `srcNodeModules`
 * into `destNodeModules`. Throws when a built binary is missing, so a package
 * that could not open a terminal is never produced quietly.
 */
export function copyRuntimeModules(srcNodeModules: string, destNodeModules: string): { module: string; files: number }[] {
  return RUNTIME_MODULES.map((name) => {
    const src = path.join(srcNodeModules, name);
    if (!fs.existsSync(path.join(src, 'package.json'))) {
      throw new Error(`${name} is not installed in ${srcNodeModules}; run npm install in desktop/ first`);
    }
    for (const binary of BUILT_BINARIES) {
      if (!fs.existsSync(path.join(src, binary))) {
        throw new Error(`${name}/${binary} is missing; run npm run rebuild:native in desktop/ first`);
      }
    }
    const files = walk(src).filter(isRuntimeFile);
    for (const file of files) {
      const to = path.join(destNodeModules, name, file);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(src, file), to); // keeps the mode, so spawn-helper stays executable
    }
    return { module: name, files: files.length };
  });
}

/** Where `electron-forge package` leaves the app, and the binary to launch. */
/** Names another folder for the packaged app (absolute path). */
export const PACKAGE_OUT_ENV = 'FOUNDEROS_WORKSPACE_OUT';

/**
 * Where `npm run package` writes the app: `desktop/out`, or wherever the
 * environment says, so a check can package and run a fresh build while the
 * app in `out/` is open (replacing a running app's files breaks it).
 */
export function packageOutDir(desktopDir: string, env: Record<string, string | undefined>): string {
  const named = env[PACKAGE_OUT_ENV];
  if (named && path.isAbsolute(named)) return named;
  return path.join(desktopDir, 'out');
}

/** The local signing identity that scripts/make-signing-identity.sh creates, once per Mac. */
export const SIGNING_IDENTITY = 'FounderOS Local Signing';

export function signingKeychain(home: string): string {
  return path.join(home, '.founderos-workspace', 'signing', 'desktop-signing.keychain-db');
}

/**
 * codesign arguments for a local Mac build. An ad hoc signature is different
 * on every build, so macOS treats each rebuild as a new app and asks for its
 * permissions again; the local identity makes every build the same app.
 */
export function signingArgs(keychain: string, hasKeychain: boolean): string[] {
  return hasKeychain ? ['--sign', SIGNING_IDENTITY, '--keychain', keychain, '--timestamp=none'] : ['--sign', '-'];
}

export function packagedBinary(o: { outDir: string; name: string; platform: string; arch: string }): {
  app: string;
  binary: string;
} {
  const dir = path.posix.join(o.outDir, `${o.name}-${o.platform}-${o.arch}`);
  if (o.platform === 'darwin') {
    const app = path.posix.join(dir, `${o.name}.app`);
    return { app, binary: path.posix.join(app, 'Contents', 'MacOS', o.name) };
  }
  return { app: dir, binary: path.posix.join(dir, o.platform === 'win32' ? `${o.name}.exe` : o.name) };
}
