/**
 * Radar names, keys and event matching (M03 §6.4 M5; GladOS 05 §5.4, §6).
 * Pure functions: a ping's name, its canonical key, and which event it
 * belongs to.
 */

export const AI_LEXICON =
  /\b(ai|a\.i\.|llm|gpt|chatgpt|openai|claude|anthropic|gemini|deepmind|llama|mistral|qwen|deepseek|grok|xai|sora|veo|midjourney|flux|stable diffusion|copilot|cursor|agent|agents|agentic|mcp|model context protocol|rag|embedding|transformer|diffusion|text-to-(video|image|speech)|tts|vibe coding|open[- ]weights?|fine-?tun\w*|inference|reasoning model|multimodal|aiart|ghibliai)\b/i;

const LAUNCH_PHRASE = /^(introducing|announcing|meet|launching|say hello to|releasing|now available|available now|today we)|\b(launch(es|ed)?|released?|is here|now (available|in)|general availability|preview|rolling out)\b/i;
// GladOS wrote one /i regex, which makes "time by 96%" a version and contradicts its own example
// ("Sophos cuts threat investigation time by 96% ..." is not a launch). The versioned name stays case-sensitive.
const VERSIONED_NAME = /\b[A-Z][\w-]*[ -]v?\d+(\.\d+)*\b/;
export const LAUNCH_RE = { test: (text: string): boolean => LAUNCH_PHRASE.test(text) || VERSIONED_NAME.test(text) };

const LAUNCH_VERB = /^(introducing|announcing|meet|launching|say hello to|releasing|welcome)\s+/i;

/** Quant and mirror reuploads are not launches. */
export const REUPLOADER_ORGS = ["unsloth", "bartowski", "lmstudio-community", "mlx-community", "thebloke", "quantfactory", "maziyarpanahi", "bullerwins", "devquasar"];

/** A tweet from one of these with a launch phrase is a vendor launch ping (detection rule only; polled only when watched). */
export const VENDOR_X_HANDLES = ["openai", "anthropicai", "googledeepmind", "geminiapp", "xai", "mistralai", "aiatmeta", "alibaba_qwen", "deepseek_ai", "huggingface"];

export const DISTINCT_SUFFIXES = ["mini", "nano", "pro", "flash", "lite", "turbo", "max", "ultra", "haiku", "sonnet", "opus", "small", "medium", "large", "vision", "code", "coder", "realtime", "audio", "image", "video"];

const STOPWORDS = new Set(["the", "a", "an", "our", "new", "now", "available", "today", "model"]);
const VENDOR_WORDS = new Set(["openai", "anthropic", "google", "deepmind", "meta", "xai", "mistral", "alibaba", "huggingface", "microsoft", "nvidia"]);
const FAMILY_WORDS = new Set(["gemini", "claude", "llama", "mistral", "qwen", "grok", "sora", "veo", "gpt", "deepseek"]);
const HF_DROP = /^(\d+(\.\d+)?[bmk]|a\d+b|instruct|it|chat|base|gguf|awq|gptq|fp8|bf16|int4|int8|mlx|\d+bit|preview|hf)$/;
const VERSION = /^v?\d+(\.\d+)*[a-z]?$/;
const H = 3_600_000;
const DAY = 24 * H;

/** A ping title to a product name: drop a launch verb, cut at the first `:`, ` | `, ` (` or ` with `; 1 to 6 words with a capital or a version. */
export function nameFromTitle(title: string): string | null {
  let t = title.normalize("NFKC").trim().replace(/^(show hn|launch hn):\s*/i, "");
  t = t.replace(LAUNCH_VERB, "");
  const cut = t.search(/:| \| | \(| with /i);
  if (cut >= 0) t = t.slice(0, cut);
  t = t.trim().replace(/[.!?,;]+$/, "");
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length < 1 || words.length > 6) return null;
  if (!words.some((w) => /^[A-Z]/.test(w) || /\d/.test(w))) return null;
  return t;
}

/** `Qwen/Qwen4-32B-Instruct-AWQ` to `qwen4`: the repo name without size, tuning and quant tokens. */
export function hfFamily(id: string): string {
  const name = (id.includes("/") ? id.slice(id.indexOf("/") + 1) : id).toLowerCase();
  const kept = name.split(/[-_]/).filter((t) => t && !HF_DROP.test(t));
  return kept.join("-") || name;
}

export const hfOrg = (id: string): string => (id.includes("/") ? id.slice(0, id.indexOf("/")).toLowerCase() : "");

/** Space-separated canonical tokens of free text (the shared steps of canonicalKey, without the verb, stopword and vendor rules). */
export function normTokens(text: string): string[] {
  let t = text.normalize("NFKC").toLowerCase();
  t = t.replace(/([a-z0-9])[_/-](?=[a-z0-9])/g, "$1 ");
  t = t.replace(/\b([a-z]{3,})(\d)/g, "$1 $2");
  t = t.replace(/[^a-z0-9. ]+/g, " ").replace(/(^|\s)\.+|\.+(\s|$)/g, " ");
  return t.split(/\s+/).filter(Boolean);
}

/** The canonical key of a product name: `Introducing GPT-6 Astra: our smartest model` gives `gpt-6-astra`. */
export function canonicalKey(name: string): string {
  let t = name.normalize("NFKC").toLowerCase().trim().replace(LAUNCH_VERB, "");
  const colon = t.indexOf(":");
  if (colon >= 0) t = t.slice(0, colon);
  let tokens = normTokens(t).filter((x) => !STOPWORDS.has(x));
  if (tokens.length >= 3 && VENDOR_WORDS.has(tokens[0]) && !FAMILY_WORDS.has(tokens[0])) tokens = tokens.slice(1);
  return tokens.join("-");
}

export const versionTokens = (key: string): string[] => key.split("-").filter((t) => t && VERSION.test(t));
export const keyTokens = (key: string): string[] => key.split("-").filter((t) => t && !VERSION.test(t));

/** A URL for dedupe: host without www, path without a trailing slash, no query or hash. */
export function canonicalUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, "").toLowerCase()}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** Rule R4: equal versions, the shorter's other tokens inside the longer's, 2+ tokens, no distinct suffix among the extras. */
export function containMatch(a: string, b: string): boolean {
  if (!a || !b || a === b) return a === b && Boolean(a);
  const [s, l] = a.split("-").length <= b.split("-").length ? [a, b] : [b, a];
  if (s.split("-").length < 2) return false;
  if (!sameSet(versionTokens(s), versionTokens(l))) return false;
  const sk = keyTokens(s);
  const lk = keyTokens(l);
  if (!sk.every((t) => lk.includes(t))) return false;
  const extra = lk.filter((t) => !sk.includes(t));
  return !extra.some((t) => DISTINCT_SUFFIXES.includes(t));
}

export type EventKeys = { id: string; key: string; aliases: string[]; firstSeenAt: string; urls: string[]; repos: string[] };
export type MatchRule = "key" | "url" | "repo" | "contain";

/** Which event a ping belongs to (R1 key or alias, R2 URL, R3 same repo, R4 contain within 14 days); first hit wins. */
export function matchEvent(p: { key: string | null; url: string | null; repo: string | null; at: string }, events: readonly EventKeys[]): { id: string; rule: MatchRule } | null {
  const at = Date.parse(p.at);
  const live = events.filter((e) => Math.abs(at - Date.parse(e.firstSeenAt)) <= 30 * DAY);
  if (p.key) for (const e of live) if (e.key === p.key || e.aliases.includes(p.key)) return { id: e.id, rule: "key" };
  const u = canonicalUrl(p.url);
  if (u) for (const e of live) if (e.urls.includes(u)) return { id: e.id, rule: "url" };
  if (p.repo) for (const e of live) if (e.repos.includes(p.repo)) return { id: e.id, rule: "repo" };
  if (p.key) for (const e of live) if (at - Date.parse(e.firstSeenAt) <= 14 * DAY && [e.key, ...e.aliases].some((k) => containMatch(p.key!, k))) return { id: e.id, rule: "contain" };
  return null;
}

/** Coverage rule C1: the key's tokens appear in the text as whole words, in order. */
export function mentions(text: string, key: string): boolean {
  if (!key) return false;
  const hay = ` ${normTokens(text).join(" ")} `;
  return hay.includes(` ${key.split("-").join(" ")} `);
}

/** Coverage rule C2: every token of the key appears in the text within 40 characters of the others. */
export function familyVersionNear(text: string, key: string): boolean {
  const tokens = key.split("-").filter(Boolean);
  if (tokens.length < 2 || versionTokens(key).length === 0) return false;
  const hay = ` ${normTokens(text).join(" ")} `;
  const at = tokens.map((t) => hay.indexOf(` ${t} `));
  if (at.some((i) => i < 0)) return false;
  return Math.max(...at) - Math.min(...at) <= 40;
}
