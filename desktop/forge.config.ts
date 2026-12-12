import type { ForgeConfig } from "@electron-forge/shared-types";
import { MakerSquirrel } from "@electron-forge/maker-squirrel";
import { MakerZIP } from "@electron-forge/maker-zip";
import { MakerDeb } from "@electron-forge/maker-deb";
import { MakerRpm } from "@electron-forge/maker-rpm";
import { MakerDMG } from "@electron-forge/maker-dmg";
import { VitePlugin } from "@electron-forge/plugin-vite";
import { AutoUnpackNativesPlugin } from "@electron-forge/plugin-auto-unpack-natives";
import { PublisherGitHub } from "@electron-forge/publisher-github";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { FuseV1Options, FuseVersion } from "@electron/fuses";
import { rebuild } from "@electron/rebuild";
import fs from "node:fs";
import path from "node:path";
import { macSigning } from "./scripts/mac-signing";
import {
  missingResources,
  pruneOtherTargets,
  requiredResources,
} from "./scripts/package-resources";

// @electron-forge/plugin-vite bundles app code but does NOT copy node_modules,
// so externalized modules (native better-sqlite3, electron-store) go missing and
// the app crashes at require(). This copies those modules + their full dependency
// trees into the packaged app; AutoUnpackNativesPlugin then unpacks the .node.
function copyModuleTree(
  name: string,
  srcNM: string,
  destNM: string,
  seen = new Set<string>(),
) {
  if (seen.has(name)) return;
  seen.add(name);
  const src = path.join(srcNM, name);
  if (!fs.existsSync(src)) return;
  fs.cpSync(src, path.join(destNM, name), {
    recursive: true,
    dereference: true,
  });
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(src, "package.json"), "utf8"),
    );
    for (const dep of Object.keys(pkg.dependencies || {}))
      copyModuleTree(dep, srcNM, destNM, seen);
  } catch {
    /* no package.json deps to follow */
  }
}

// The web app the package serves over app://localhost/ (src/main/web-target.ts
// and app-protocol.ts). `npm run build:frontend` builds it (cd web && npm run
// build); FOS_WEB_DIST points at another build, for example a test fixture.
const WEB_DIST = path.resolve(
  __dirname,
  process.env.FOS_WEB_DIST || "../web/dist",
);
// Where src/main/window.ts looks for it: next to the main bundle (.vite/build).
const PACKAGED_RENDERER_DIR = path.join(".vite", "renderer", "main_window");

function copyWebDist(buildPath: string) {
  if (!fs.existsSync(path.join(WEB_DIST, "index.html"))) {
    throw new Error(
      `No web build at ${WEB_DIST} (index.html missing). Run npm run build:frontend first.`,
    );
  }
  const dest = path.join(buildPath, PACKAGED_RENDERER_DIR);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(WEB_DIST, dest, { recursive: true, dereference: true });
  console.log(`[package] copied web app ${WEB_DIST} -> ${PACKAGED_RENDERER_DIR}`);
}

// Signing and notarization need Apple credentials; without them the build is
// unsigned and says so (scripts/mac-signing.ts, BLOCKERS.md X32).
const signing = macSigning();

const config: ForgeConfig = {
  hooks: {
    // Before packaging: say how the app is signed, and refuse to package
    // without the web app, the local server or the engine for this target
    // (`npm run make` builds them first; see scripts/package-resources.ts).
    prePackage: async (_forgeConfig: unknown, platform: string, arch: string) => {
      if (platform === "darwin") {
        for (const note of signing.notes) console.log(`[package] ${note}`);
      }
      const missing = missingResources(
        requiredResources(__dirname, WEB_DIST, platform, arch),
      );
      if (missing.length > 0) {
        throw new Error(
          `Cannot package FounderOS for ${platform}-${arch}:\n  ${missing.join("\n  ")}`,
        );
      }
    },
    packageAfterCopy: async (...args: unknown[]) => {
      const [buildPath] = typeof args[0] === "string" ? args : args.slice(1);
      // Plain copy of web/dist into the renderer resources.
      copyWebDist(String(buildPath));
      // Copy externalized native/runtime modules into the package (see comment above).
      const srcNM = path.join(process.cwd(), "node_modules");
      const destNM = path.join(String(buildPath), "node_modules");
      fs.mkdirSync(destNM, { recursive: true });
      for (const m of [
        "better-sqlite3",
        "electron-store",
        "electron-updater",
        "node-pty",
      ]) {
        copyModuleTree(m, srcNM, destNM);
      }
    },
    packageAfterPrune: async (...args: unknown[]) => {
      const [buildPath, electronVersion, platform, arch] =
        typeof args[0] === "string" ? args : args.slice(1);
      await rebuild({
        buildPath: String(buildPath),
        electronVersion: String(electronVersion),
        arch: String(arch),
        onlyModules: ["better-sqlite3", "node-pty"],
        force: true,
      });
      console.log(
        `[package] rebuilt native modules for Electron ${electronVersion} (${platform}/${arch})`,
      );
    },
  },
  packagerConfig: {
    // node-pty executes its adjacent spawn-helper binary at runtime. Unpacking
    // only the .node file leaves that helper trapped inside app.asar, which
    // makes every local shell fail with `posix_spawn failed` on macOS.
    asar: { unpackDir: "node_modules/node-pty" },
    icon: "./resources/icons/icon",
    appBundleId: "com.founderos.desktop",
    appCopyright: "Copyright © 2026 FounderOS",
    extraResource: [
      "./resources/bin",
      "./resources/engine",
      "./resources/icons",
      "./src/main/database/migrations",
      // Canopy's release (W13-33), when desktop/scripts/stage-canopy.sh has
      // staged one; a build without it reports Canopy as not available.
      ...(fs.existsSync(path.join(__dirname, "resources", "canopy")) ? ["./resources/canopy"] : []),
      // The PTY daemon and its pinned Node 22 runtime (T, CR51), staged by
      // desktop/scripts/stage-pty-daemon.sh. Outside the asar on purpose: a
      // plain Node runs it, so the RunAsNode fuse below stays off; main checks
      // the bundle's SHA-256 before every spawn.
      "./resources/pty-daemon",
      // Apache 2.0: the distribution carries the licence and the NOTICE file.
      "../LICENSE",
      "../NOTICE",
    ],
    // Register the founderos:// deep-link scheme so the OS routes OAuth
    // callbacks (and other deep links) back into the packaged app.
    protocols: [
      {
        name: "FounderOS",
        schemes: ["founderos"],
      },
    ],
    // Merge additional Info.plist settings (for permission descriptions)
    extendInfo: "./resources/Info.plist",
    // extraResource copies resources/bin and resources/engine whole; keep only
    // this package's platform-arch folder in each.
    afterCopyExtraResources: [
      async ({ buildPath, platform, arch }) => {
        // buildPath is the app's Resources/app folder; extra resources sit
        // beside it in Resources.
        const removed = pruneOtherTargets(path.dirname(buildPath), platform, arch);
        if (removed.length > 0) {
          console.log(`[package] kept only ${platform}-${arch} in resources/bin and resources/engine`);
        }
      },
    ],
    // macOS signing and notarization (scripts/mac-signing.ts): APPLE_IDENTITY
    // signs (hardened runtime, resources/entitlements.mac.plist); APPLE_ID,
    // APPLE_PASSWORD and APPLE_TEAM_ID notarize a signed build. Neither runs
    // without its variables.
    osxSign: signing.osxSign,
    osxNotarize: signing.osxNotarize,
  },
  rebuildConfig: {},
  makers: [
    new MakerSquirrel({
      name: "FounderOS",
      setupIcon: "./resources/icons/icon.ico",
    }),
    new MakerZIP({}, ["darwin"]),
    new MakerDMG({
      icon: "./resources/icons/icon.icns",
      background: "./resources/dmg-background.png",
      // 720x540 window matches the background (dmg-background@2x.png is the
      // Retina copy; scripts/generate-icons.js draws both); icons sit at the
      // ends of the arrow it draws (app on the left, Applications right).
      additionalDMGOptions: {
        window: { size: { width: 720, height: 540 } },
      },
      contents: (opts: { appPath: string }) => [
        { x: 200, y: 280, type: "file", path: opts.appPath },
        { x: 520, y: 280, type: "link", path: "/Applications" },
      ],
    }),
    new MakerRpm({
      options: {
        icon: "./resources/icons/icon.png",
        bin: "FounderOS",
        // Adds StartupWMClass so docks match the running window to the entry.
        // electron-installer-common honours desktopTemplate for rpm as well;
        // the rpm maker's types just omit it.
        ...({ desktopTemplate: "./resources/linux/desktop.ejs" } as object),
        // Register the founderos:// deep link (OAuth return path)
        mimeType: ["x-scheme-handler/founderos"],
      },
    }),
    new MakerDeb({
      options: {
        icon: "./resources/icons/icon.png",
        maintainer: "FounderOS",
        // Packaged executable is "FounderOS" (the productName), not the
        // package.json name the maker defaults to.
        bin: "FounderOS",
        // Adds StartupWMClass so docks match the running window to the entry
        desktopTemplate: "./resources/linux/desktop.ejs",
        // Register the founderos:// deep link (OAuth return path)
        mimeType: ["x-scheme-handler/founderos"],
      },
    }),
  ],
  plugins: [
    new AutoUnpackNativesPlugin({}),
    // W01-SEC-05h: the packaged binary can't be turned into a plain Node
    // runtime (ELECTRON_RUN_AS_NODE), take NODE_OPTIONS or --inspect from
    // whoever launches it, or load app code from anywhere but its own
    // app.asar, whose hash is checked against Info.plist at startup. Flipped
    // on the Electron binary at package time (before signing; an unsigned
    // arm64 build is ad-hoc re-signed by the plugin).
    // tests/electron/packaged/fuses.spec.ts reads the packaged fuse wire.
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    }),
    new VitePlugin({
      // `build` can specify multiple entry builds
      build: [
        {
          // Main process entry point
          entry: "src/main/index.ts",
          config: "vite.main.config.ts",
          target: "main",
        },
        {
          // Preload script entry point
          entry: "src/preload/index.ts",
          config: "vite.preload.config.ts",
          target: "preload",
        },
        {
          // The BusinessOS desktop window's preload (W13-09): only
          // window.electron.terminal, over fos:local-pty:*.
          entry: "src/preload/desktop.ts",
          config: "vite.preload.config.ts",
          target: "preload",
        },
      ],
      // No renderer build: the renderer is web/, built by its own Vite config
      // and copied in by the packageAfterCopy hook above.
      renderer: [],
    }),
  ],
  // No default release target: a GitHub publisher exists only when both
  // FOUNDEROS_RELEASE_OWNER and FOUNDEROS_RELEASE_REPO are set.
  publishers:
    process.env.FOUNDEROS_RELEASE_OWNER && process.env.FOUNDEROS_RELEASE_REPO
      ? [
          new PublisherGitHub({
            repository: {
              owner: process.env.FOUNDEROS_RELEASE_OWNER,
              name: process.env.FOUNDEROS_RELEASE_REPO,
            },
            prerelease: false,
            draft: true,
          }),
        ]
      : [],
};

export default config;
