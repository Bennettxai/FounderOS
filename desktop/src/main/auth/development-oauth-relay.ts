import { createServer, type Server } from "node:http";

// The development OAuth return path (dev Electron only): the system browser
// lands on http://127.0.0.1:<port>/auth/callback, and the query goes to the
// same check as a founderos://auth/callback deep link (auth/desktop-sign-in.ts,
// W01-SEC-05g). The relay installs nothing itself: a callback the app didn't
// start (any `?token=`, or a state it never issued) is refused with 403, so a
// page on this Mac can't sign the dev app into another account (F-10).
//
// FOS_DEV_OAUTH_RELAY_PORT moves it off the default port, which automated
// runs use so they never reach a developer's running app.

export const DEVELOPMENT_OAUTH_RELAY_PORT = 43821;

export function developmentRelayPort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.FOS_DEV_OAUTH_RELAY_PORT?.trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isInteger(n) && n >= 0 && n < 65536 ? n : DEVELOPMENT_OAUTH_RELAY_PORT;
}

export interface DevelopmentOAuthRelay {
  url: string;
  close(): Promise<void>;
}

// onCallback returns true when it accepted the callback and signed in.
export async function startDevelopmentOAuthRelay(
  onCallback: (params: URLSearchParams) => Promise<boolean>,
  port = DEVELOPMENT_OAUTH_RELAY_PORT,
): Promise<DevelopmentOAuthRelay> {
  const server = createServer(async (request, response) => {
    const requestUrl = new URL(request.url || "/", `http://127.0.0.1:${port}`);

    if (request.method !== "GET" || requestUrl.pathname !== "/auth/callback") {
      response.writeHead(404, { "Cache-Control": "no-store" });
      response.end("Not found");
      return;
    }

    try {
      const accepted = await onCallback(requestUrl.searchParams);
      if (!accepted) {
        response.writeHead(403, { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" });
        response.end("FounderOS didn't start this sign-in, so it was ignored.");
        return;
      }
      response.writeHead(200, {
        "Cache-Control": "no-store",
        "Content-Type": "text/html; charset=utf-8",
      });
      response.end(
        "<!doctype html><meta charset=\"utf-8\"><title>Signed in - FounderOS</title><p>Signed in. You can close this window.</p>",
      );
    } catch (error) {
      console.error("[auth] development OAuth relay failed", error);
      response.writeHead(500, { "Cache-Control": "no-store" });
      response.end("FounderOS could not finish signing in");
    }
  });

  await listen(server, port);
  const address = server.address();
  if (!address || typeof address === "string") {
    await close(server);
    throw new Error("Development OAuth relay did not bind to a TCP port");
  }

  return {
    url: `http://127.0.0.1:${address.port}/auth/callback`,
    close: () => close(server),
  };
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}

function close(server: Server): Promise<void> {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
