import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Plugin, ViteDevServer } from 'vite';
import { contentSecurityPolicy, inlineScriptHashes } from './csp';

/**
 * The CSP header on Vite's dev and preview servers (W01-SEC-05c), so the
 * browser, Playwright and the Electron shell on :5300 run under the same
 * policy as app:// and, from P1, the Go server.
 *
 * - preview: hashes from the built `dist/index.html`, re-read when it changes.
 * - dev: hashes from index.html after Vite's own transforms (which add the
 *   React refresh preamble inline), re-computed when index.html changes; the
 *   HMR socket is allowed on the page's own host.
 */
function mtimeOf(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

export function fosCsp(opts: { api: string; frameSrc: string[] }): Plugin {
  const header = (scriptHashes: string[], connectExtra: string[] = []) =>
    contentSecurityPolicy({
      api: opts.api,
      scriptHashes,
      frameSrc: opts.frameSrc,
      connectExtra,
    });

  const cachedBy = <T>(file: string, make: () => Promise<T> | T) => {
    let mtime = -1;
    let value: Promise<T> | null = null;
    return () => {
      const now = mtimeOf(file);
      if (!value || now !== mtime) {
        mtime = now;
        value = Promise.resolve(make());
      }
      return value;
    };
  };

  return {
    name: 'fos-csp',
    configureServer(server: ViteDevServer) {
      const indexHtml = path.resolve(server.config.root, 'index.html');
      const hashes = cachedBy(indexHtml, async () => inlineScriptHashes(await server.transformIndexHtml('/', readFileSync(indexHtml, 'utf8'))));
      server.middlewares.use((req, res, next) => {
        hashes()
          .then((h) => {
            const host = req.headers.host;
            res.setHeader('Content-Security-Policy', header(h, host ? [`ws://${host}`] : []));
            next();
          })
          .catch(next);
      });
    },
    configurePreviewServer(server) {
      const indexHtml = path.resolve(server.config.root, server.config.build.outDir, 'index.html');
      const hashes = cachedBy(indexHtml, () => {
        try {
          return inlineScriptHashes(readFileSync(indexHtml, 'utf8'));
        } catch {
          return [];
        }
      });
      server.middlewares.use((_req, res, next) => {
        hashes()
          .then((h) => {
            res.setHeader('Content-Security-Policy', header(h));
            // W01-SEC-15a: the ZAP baseline flags a production build served
            // without nosniff (alert 10021). make fos-app serves it this way.
            res.setHeader('X-Content-Type-Options', 'nosniff');
            next();
          })
          .catch(next);
      });
    },
  };
}
