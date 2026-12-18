// Modeled on FounderOS-2.0 desktop/forge.config.ts (Apache-2.0, see
// THIRD_PARTY_NOTICES.md): Electron Forge with the Vite plugin, one main and
// one preload build, and node-pty copied into the package by a hook. Changed:
// a real renderer build (React, index.html), only node-pty's runtime files are
// copied (scripts/package-native.ts), no updater, publishers or bundled
// backends. Local Mac builds are signed with this Mac's own identity when
// scripts/make-signing-identity.sh has made one, so macOS keeps the app's
// permissions across rebuilds, and with an ad hoc signature otherwise.
// Distribution to other Macs needs a Developer ID and notarization
// (docs/desktop-app.md).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerZIP } from '@electron-forge/maker-zip';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { copyRuntimeModules, packageOutDir, SIGNING_IDENTITY, signingArgs, signingKeychain } from './scripts/package-native';

const config: ForgeConfig = {
  // desktop/out, unless FOUNDEROS_WORKSPACE_OUT names another folder.
  outDir: packageOutDir(__dirname, process.env),
  packagerConfig: {
    name: 'FounderOS Workspace',
    appBundleId: 'com.founderos.workspace',
    appCategoryType: 'public.app-category.productivity',
    // Older builds registered the OS emblem as electron.icns at version 0.1.0.
    buildVersion: '2',
    extendInfo: { CFBundleIconFile: 'FounderOS.icns' },
    icon: './assets/icon',
    extraResource: './assets/icon.png', // Same artwork for app.dock.setIcon at launch.
    // node-pty runs its spawn-helper binary at runtime; keep the module out of
    // app.asar so the helper can execute.
    asar: { unpackDir: 'node_modules/node-pty' },
  },
  hooks: {
    // The Vite plugin packages only .vite/ and package.json; the main bundle
    // loads node-pty from node_modules, so put it there.
    packageAfterCopy: async (_forgeConfig, buildPath) => {
      const copied = copyRuntimeModules(path.join(__dirname, 'node_modules'), path.join(buildPath, 'node_modules'));
      for (const c of copied) console.log(`[package] copied ${c.module}: ${c.files} runtime files`);
    },
    // Renaming Electron and replacing its icon invalidates the original resource seal.
    postPackage: async ({ packagerConfig }, { platform, outputPaths }) => {
      if (process.platform !== 'darwin' || platform !== 'darwin' || packagerConfig?.osxSign) return;
      const keychain = signingKeychain(os.homedir());
      const local = existsSync(keychain);
      // Its password is empty; it is locked again after every restart of the Mac.
      if (local) execFileSync('/usr/bin/security', ['unlock-keychain', '-p', '', keychain]);
      for (const dir of outputPaths) {
        const app = path.join(dir, packagerConfig?.name + '.app');
        try {
          execFileSync('/usr/bin/codesign', ['--force', '--deep', ...signingArgs(keychain, local), app]);
        } catch (cause) {
          if (!local) throw cause;
          throw new Error(
            `Signing as "${SIGNING_IDENTITY}" failed. Run scripts/make-signing-identity.sh again, or move ${keychain} away to build with an ad hoc signature.`,
            { cause },
          );
        }
        execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
      }
    },
  },
  rebuildConfig: {
    onlyModules: ['node-pty'],
  },
  makers: [new MakerZIP({}, ['darwin'])],
  plugins: [
    new VitePlugin({
      build: [
        { entry: 'src/main/main.ts', config: 'vite.main.config.ts', target: 'main' },
        { entry: 'src/preload/preload.ts', config: 'vite.preload.config.ts', target: 'preload' },
      ],
      renderer: [{ name: 'main_window', config: 'vite.renderer.config.ts' }],
    }),
  ],
};

export default config;
