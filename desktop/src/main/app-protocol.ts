import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { contentSecurityPolicy, inlineScriptHashes, parseFrameSrc } from "../../../web/csp";

// The app:// protocol handler that serves the packaged web app (upstream's
// handler, moved out of index.ts so it can be tested without Electron):
// - SPA fallback: any path whose last segment has no file extension, and any
//   missing file, is answered with index.html so the client router takes it.
// - Byte ranges for media, which net.fetch(file://) does not honour.
// - Traversal guard: a request can never read outside the renderer root.
// - CSP (W01-SEC-05c): every response carries FounderOS's policy
//   (web/csp.ts), with the hashes of the inline scripts in this build's
//   index.html, computed from the file at startup.

// MIME types for media assets served with byte-range support. Only these
// extensions take the range-aware fs read path; everything else uses fetchFile.
export const MEDIA_MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".ogg": "video/ogg",
  ".ogv": "video/ogg",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".aac": "audio/aac",
  ".oga": "audio/ogg",
  ".flac": "audio/flac",
};

// Fetches a file:// URL. Electron passes net.fetch.
export type FileFetcher = (fileUrl: string) => Promise<Response>;

// The policy for the web build in rendererRoot, calling the API at apiUrl.
export function rendererCsp(rendererRoot: string, apiUrl: string, env: NodeJS.ProcessEnv = process.env): string {
  let html = "";
  try {
    html = fs.readFileSync(path.join(rendererRoot, "index.html"), "utf8");
  } catch {
    // No build: nothing inline is allowed.
  }
  return contentSecurityPolicy({
    api: apiUrl,
    scriptHashes: inlineScriptHashes(html),
    frameSrc: parseFrameSrc(env.FOS_CSP_FRAME_SRC),
  });
}

function withCsp(response: Response, csp: string | undefined): Response {
  if (!csp) return response;
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", csp);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function createAppProtocolHandler(options: {
  rendererRoot: string;
  fetchFile: FileFetcher;
  csp?: string;
}): (request: Request) => Promise<Response> {
  const handle = serveRenderer(options);
  return async (request) => withCsp(await handle(request), options.csp);
}

function serveRenderer(options: {
  rendererRoot: string;
  fetchFile: FileFetcher;
}): (request: Request) => Promise<Response> {
  const rendererRoot = path.resolve(options.rendererRoot);
  const { fetchFile } = options;
  const indexHtmlUrl = pathToFileURL(path.join(rendererRoot, "index.html")).href;

  return async (request) => {
    const url = new URL(request.url);

    // Decode (e.g. %20) and strip the query/hash so only the path is matched.
    let requestPath: string;
    try {
      requestPath = decodeURIComponent(url.pathname);
    } catch {
      return new Response("Bad request", { status: 400 });
    }

    // A request is for a real asset only when its last segment has a file
    // extension (.js, .css, .png, ...). Everything else - "/", "/settings",
    // deep client-side routes - is an SPA navigation and gets index.html.
    const lastSegment = requestPath.split("/").pop() ?? "";
    if (!lastSegment.includes(".")) {
      return fetchFile(indexHtmlUrl);
    }

    // Resolve the asset inside the renderer root. normalize + the leading
    // "../" strip keep it inside; the containment check is the backstop.
    const safePath = path
      .normalize(requestPath)
      .replace(/^(\.\.(\/|\\|$))+/, "");
    const fullPath = path.join(rendererRoot, safePath);
    if (fullPath !== rendererRoot && !fullPath.startsWith(rendererRoot + path.sep)) {
      return new Response("Forbidden", { status: 403 });
    }

    // Media files must be served with byte-range support, or <video>/<audio>
    // fail with ERR_UNEXPECTED. Read the file directly and honour Range:
    // 206 Partial Content with Content-Range when ranged, else 200.
    const ext = path.extname(lastSegment).toLowerCase();
    const contentType = MEDIA_MIME[ext];
    if (contentType) {
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile()) {
          const total = stat.size;
          const rangeHeader = request.headers.get("range");
          const rangeMatch = rangeHeader ? /bytes=(\d*)-(\d*)/.exec(rangeHeader) : null;

          if (rangeMatch) {
            let start = rangeMatch[1] ? parseInt(rangeMatch[1], 10) : 0;
            let end = rangeMatch[2] ? parseInt(rangeMatch[2], 10) : total - 1;
            if (Number.isNaN(start)) start = 0;
            if (Number.isNaN(end) || end >= total) end = total - 1;

            // Unsatisfiable range: 416 with the resource size.
            if (start > end || start >= total) {
              return new Response(null, {
                status: 416,
                headers: { "Content-Range": `bytes */${total}` },
              });
            }

            const length = end - start + 1;
            const buffer = Buffer.alloc(length);
            const fd = fs.openSync(fullPath, "r");
            try {
              fs.readSync(fd, buffer, 0, length, start);
            } finally {
              fs.closeSync(fd);
            }
            return new Response(buffer, {
              status: 206,
              headers: {
                "Content-Type": contentType,
                "Content-Length": String(length),
                "Accept-Ranges": "bytes",
                "Content-Range": `bytes ${start}-${end}/${total}`,
              },
            });
          }

          // No Range header: full 200, still advertising range support.
          const buffer = fs.readFileSync(fullPath);
          return new Response(buffer, {
            status: 200,
            headers: {
              "Content-Type": contentType,
              "Content-Length": String(total),
              "Accept-Ranges": "bytes",
            },
          });
        }
      } catch {
        // Fall through to the standard fetch + SPA fallback below.
      }
    }

    // A file that does not exist falls back to the SPA shell rather than
    // Chromium's 404 page.
    try {
      const response = await fetchFile(pathToFileURL(fullPath).href);
      if (response.ok || response.status === 304) {
        return response;
      }
    } catch {
      // Missing file: fall back below.
    }
    return fetchFile(indexHtmlUrl);
  };
}
