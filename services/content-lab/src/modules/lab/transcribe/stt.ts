import type { WorkspaceTx } from "../../internal/workspace-tx";
import { writeOutbox } from "../store/lab.store";

/**
 * Short-form transcription (M03 §6.4 M3, S10): `openai` (whisper-1) when
 * OPENAI_API_KEY is set, else `gemini` audio input on the existing key, else
 * not_configured. TikTok needs the downloads line (off by default), so TikTok
 * is not transcribed and says so. Each file writes one outbox row (minutes).
 */
export type SttResult = { text: string; language: string | null; durationS: number; model: string };
export interface SttProvider {
  readonly name: "openai" | "gemini" | "fake";
  transcribe(audio: ArrayBuffer, filename: string): Promise<SttResult>;
}

export type SttEnv = { OPENAI_API_KEY?: string; GEMINI_API_KEY?: string; LAB_STT_PROVIDER?: string; LAB_STT_PRICE_PER_MIN_USD?: number };

export class OpenAiStt implements SttProvider {
  readonly name = "openai" as const;
  constructor(private readonly key: string, private readonly f: typeof fetch = fetch) {}
  async transcribe(audio: ArrayBuffer, filename: string): Promise<SttResult> {
    const form = new FormData();
    form.append("file", new Blob([audio]), filename);
    form.append("model", "whisper-1");
    form.append("response_format", "verbose_json");
    const r = await this.f("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${this.key}` }, body: form });
    if (!r.ok) throw new Error(`OpenAI speech to text failed: ${r.status} ${(await r.text()).replace(this.key, "[redacted]").slice(0, 200)}`);
    const j = (await r.json()) as { text?: string; language?: string; duration?: number };
    return { text: j.text ?? "", language: j.language ?? null, durationS: j.duration ?? 0, model: "whisper-1" };
  }
}

export class GeminiStt implements SttProvider {
  readonly name = "gemini" as const;
  constructor(private readonly key: string, private readonly model = "gemini-2.0-flash", private readonly f: typeof fetch = fetch) {}
  async transcribe(audio: ArrayBuffer): Promise<SttResult> {
    const b64 = Buffer.from(audio).toString("base64");
    const r = await this.f(`https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": this.key },
      body: JSON.stringify({ contents: [{ parts: [{ text: "Transcribe this audio verbatim. Reply with the transcript only." }, { inline_data: { mime_type: "audio/mp4", data: b64 } }] }] }),
    });
    if (!r.ok) throw new Error(`Gemini speech to text failed: ${r.status}`);
    const j = (await r.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = j.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    return { text, language: null, durationS: 0, model: this.model };
  }
}

export function pickProvider(env: SttEnv, f: typeof fetch = fetch): SttProvider | null {
  if (env.LAB_STT_PROVIDER !== "gemini" && env.OPENAI_API_KEY) return new OpenAiStt(env.OPENAI_API_KEY, f);
  if (env.GEMINI_API_KEY) return new GeminiStt(env.GEMINI_API_KEY, undefined, f);
  return null;
}

export class SttService {
  constructor(
    private readonly tx: WorkspaceTx,
    private readonly provider: SttProvider | null,
    private readonly perMinute: number,
    private readonly fetchMedia: (url: string) => Promise<ArrayBuffer> = async (url) => (await fetch(url)).arrayBuffer(),
  ) {}

  state(): "live" | "not_configured" {
    return this.provider ? "live" : "not_configured";
  }

  /** Transcribes posts, writing lab_transcripts, posts.transcript and one outbox row per file. */
  async transcribeRun(ws: string, runId: string | null, postIds: readonly string[]): Promise<{ done: number; costUsd: number | null }> {
    if (!this.provider) throw Object.assign(new Error("Speech to text is not set up: add OPENAI_API_KEY (or the Gemini key) to the Content Lab service."), { status: 503, code: "not_configured" });
    let done = 0;
    let cost = 0;
    let known = true;
    for (const id of postIds) {
      const post = await this.tx.run(ws, async (c) => (await c.query(`SELECT id, platform::text AS platform, media_url, duration_seconds FROM public.posts WHERE id = $1`, [id])).rows[0]);
      if (!post?.media_url || post.platform === "tiktok") continue;
      const audio = await this.fetchMedia(post.media_url);
      const res = await this.provider.transcribe(audio, `${id}.mp4`);
      const seconds = res.durationS || Number(post.duration_seconds) || 0;
      const fileCost = seconds > 0 ? (seconds / 60) * this.perMinute : null;
      if (fileCost === null) known = false;
      cost += fileCost ?? 0;
      const words = res.text.trim().split(/\s+/).filter(Boolean).length;
      await this.tx.run(ws, async (c) => {
        await c.query(
          `INSERT INTO public.lab_transcripts (post_id, workspace_id, provider, model, language, words, duration_s, cost_usd) VALUES ($1, public.fos_ws(), $2, $3, $4, $5, $6, $7)
           ON CONFLICT (post_id) DO UPDATE SET provider = EXCLUDED.provider, model = EXCLUDED.model, words = EXCLUDED.words, duration_s = EXCLUDED.duration_s, cost_usd = EXCLUDED.cost_usd`,
          [id, this.provider!.name, res.model, res.language, words, seconds || null, fileCost],
        );
        await c.query(`UPDATE public.posts SET transcript = $2 WHERE id = $1`, [id, res.text]);
        await writeOutbox(c, { run_id: runId, kind: "stt", provider: this.provider!.name === "fake" ? "fake" : this.provider!.name, model: res.model, quantity: seconds / 60, unit: "minute", cost_usd: fileCost, provider_ref: `stt:${id}` });
      });
      done++;
    }
    return { done, costUsd: known ? cost : null };
  }
}
