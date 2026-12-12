import { RequestMethod } from "@nestjs/common";

/**
 * W7 (M03 §6.3): the service binds loopback by default; CINTEL listened on
 * 0.0.0.0. CONTENT_LAB_HOST overrides it for a deliberate exposure. Go is
 * the only caller.
 */
export function listenTarget(env: NodeJS.ProcessEnv = process.env): { host: string; port: number } {
  const host = (env["CONTENT_LAB_HOST"] ?? "").trim() || "127.0.0.1";
  const port = parseInt(env["PORT"] ?? "3001", 10) || 3001;
  return { host, port };
}

/** internal/v1 sits outside the api/v1 prefix (§5.2). */
export const GLOBAL_PREFIX = "api/v1";
export const PREFIX_EXCLUDE = [{ path: "internal/(.*)", method: RequestMethod.ALL }];
