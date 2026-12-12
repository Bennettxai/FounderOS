/**
 * Install-level key checks for GET /api/v1/health/details (M03 §5.2, B12):
 * free calls only (Apify GET /v2/users/me, the model list endpoints), cached
 * 10 minutes. States: live, not_set_up, error (with the provider's message;
 * the key is never echoed).
 */
export type CapState = { state: "live" | "not_set_up" | "error"; checked_at: string; error?: string };
export type Caps = { apify: CapState; gemini: CapState; stt: CapState };
type Env = { APIFY_TOKEN?: string; GEMINI_API_KEY?: string; OPENAI_API_KEY?: string; LAB_STT_PROVIDER?: string };

const TTL_MS = 10 * 60_000;
let cache: { at: number; caps: Caps; key: string } | null = null;

export function resetCapabilityCache(): void {
  cache = null;
}

async function probe(f: typeof fetch, url: string, headers: Record<string, string>, secret: string, label: string): Promise<CapState> {
  const at = new Date().toISOString();
  try {
    const r = await f(url, { headers, signal: AbortSignal.timeout(8000) });
    if (r.ok) return { state: "live", checked_at: at };
    const body = (await r.text().catch(() => "")).split(secret).join("[redacted]").slice(0, 160);
    return { state: "error", checked_at: at, error: `${label} answered ${r.status}${body ? `: ${body}` : ""}` };
  } catch (e) {
    return { state: "error", checked_at: at, error: `${label} could not be reached: ${String((e as Error).message ?? e).split(secret).join("[redacted]")}` };
  }
}

export async function checkCapabilities(env: Env, f: typeof fetch = fetch, now = Date.now()): Promise<Caps> {
  const key = [env.APIFY_TOKEN, env.GEMINI_API_KEY, env.OPENAI_API_KEY, env.LAB_STT_PROVIDER].map((x) => (x ? x.length : 0)).join(":");
  if (cache && now - cache.at < TTL_MS && cache.key === key) return cache.caps;
  const at = new Date(now).toISOString();
  const none = (): CapState => ({ state: "not_set_up", checked_at: at });
  const [apify, gemini, openai] = await Promise.all([
    env.APIFY_TOKEN ? probe(f, "https://api.apify.com/v2/users/me", { Authorization: `Bearer ${env.APIFY_TOKEN}` }, env.APIFY_TOKEN, "Apify") : Promise.resolve(none()),
    env.GEMINI_API_KEY ? probe(f, "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", { "x-goog-api-key": env.GEMINI_API_KEY }, env.GEMINI_API_KEY, "Gemini") : Promise.resolve(none()),
    env.OPENAI_API_KEY && env.LAB_STT_PROVIDER !== "gemini" ? probe(f, "https://api.openai.com/v1/models", { Authorization: `Bearer ${env.OPENAI_API_KEY}` }, env.OPENAI_API_KEY, "OpenAI") : Promise.resolve(null),
  ]);
  const stt = openai ?? (env.GEMINI_API_KEY ? gemini : none());
  const caps = { apify, gemini, stt };
  cache = { at: now, caps, key };
  return caps;
}
