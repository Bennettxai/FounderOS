import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";

/** The platform error shape Go passes through: {error: {code, message, detail?, ref}} (SPEC §6.3). */
export class LabHttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly detail?: unknown) {
    super(message);
  }
}

export const notFound = () => new LabHttpError(404, "not_found", "Not found.");
export const badRequest = (code: string, message: string) => new LabHttpError(400, code, message);
export const conflict = (code: string, message: string, detail?: unknown) => new LabHttpError(409, code, message, detail);

type Shaped = { status: number; code: string; message: string; detail?: unknown };

/** Any error a handler throws, as the platform shape. Postgres errors never leak their text. */
export function shape(e: unknown): Shaped {
  const x = e as { status?: number; code?: string; message?: string; detail?: unknown; getStatus?: () => number; getResponse?: () => unknown };
  if (e instanceof HttpException) {
    const st = e.getStatus();
    const r = e.getResponse() as { message?: string | string[] } | string;
    const msg = typeof r === "string" ? r : Array.isArray(r.message) ? r.message.join("; ") : (r.message ?? e.message);
    return { status: st, code: st === 401 ? "unauthorized" : st === 404 ? "not_found" : st === 400 ? "bad_request" : "error", message: msg };
  }
  if (typeof x?.status === "number" && typeof x.code === "string" && x.status >= 400 && x.status < 600) {
    return { status: x.status, code: x.code, message: x.message ?? "Error.", detail: x.detail };
  }
  // node-postgres errors carry a 5-char SQLSTATE in `code`.
  if (typeof x?.code === "string" && /^[0-9A-Z]{5}$/.test(x.code)) {
    if (x.code === "23505") return { status: 409, code: "exists", message: "That already exists." };
    if (x.code === "P0001") return { status: 409, code: "refused", message: x.message ?? "Refused." };
    if (x.code === "22P02") return { status: 404, code: "not_found", message: "Not found." };
    if (x.code === "23514" || x.code === "23502") return { status: 400, code: "invalid", message: "A field is out of range." };
    return { status: 500, code: "database_error", message: "The Content Lab database refused the request." };
  }
  return { status: 500, code: "internal", message: "The Content Lab service hit an error." };
}

@Catch()
export class InternalErrorFilter implements ExceptionFilter {
  catch(e: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<FastifyRequest>();
    const res = ctx.getResponse<FastifyReply>();
    const s = shape(e);
    if (s.status >= 500) new Logger("InternalApi").error(`${req.method} ${req.url}: ${(e as Error)?.stack ?? String(e)}`);
    const ref = (req.headers["x-request-id"] as string | undefined) ?? `cl_${Date.now().toString(36)}`;
    const body: { error: Record<string, unknown> } = { error: { code: s.code, message: s.message, ref } };
    if (s.detail !== undefined) body.error["detail"] = s.detail;
    void res.status(s.status).send(body);
  }
}
