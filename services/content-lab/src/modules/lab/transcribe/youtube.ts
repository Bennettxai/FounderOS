/**
 * YouTube transcripts (W16): moved from CINTEL's fetch-transcript edge
 * function into the Nest service. First the video page's caption tracks
 * (free, no key), then RapidAPI youtube-transcript3 when RAPIDAPI_KEY is set.
 */
export type Fetcher = (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; text: () => Promise<string>; json: () => Promise<unknown> }>;

export function videoIdOf(url: string): string | null {
  const m = url.match(/(?:v=|youtu\.be\/|\/shorts\/|\/embed\/)([A-Za-z0-9_-]{11})/) ?? url.match(/^([A-Za-z0-9_-]{11})$/);
  return m ? m[1] : null;
}

const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();

/** Text from a timedtext XML document. */
export function timedTextToPlain(xml: string): string {
  return [...xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map((m) => decode(m[1])).filter(Boolean).join(" ").trim();
}

export async function fetchYouTubeTranscript(videoId: string, f: Fetcher, rapidApiKey?: string): Promise<{ text: string; source: "captions" | "rapidapi" } | null> {
  try {
    const page = await f(`https://www.youtube.com/watch?v=${videoId}&hl=en`);
    if (page.ok) {
      const html = await page.text();
      const m = html.match(/"captionTracks":(\[.*?\])/);
      if (m) {
        const tracks = JSON.parse(m[1]) as { baseUrl: string; languageCode?: string; kind?: string }[];
        const track = tracks.find((t) => t.languageCode?.startsWith("en") && t.kind !== "asr") ?? tracks.find((t) => t.languageCode?.startsWith("en")) ?? tracks[0];
        if (track?.baseUrl) {
          const xml = await f(track.baseUrl.replace(/\\u0026/g, "&"));
          if (xml.ok) {
            const text = timedTextToPlain(await xml.text());
            if (text.length > 10) return { text, source: "captions" };
          }
        }
      }
    }
  } catch {
    // fall through to RapidAPI
  }
  if (!rapidApiKey) return null;
  const r = await f(`https://youtube-transcript3.p.rapidapi.com/api/transcript?videoId=${videoId}&lang=en`, { headers: { "X-RapidAPI-Key": rapidApiKey, "X-RapidAPI-Host": "youtube-transcript3.p.rapidapi.com" } });
  if (!r.ok) return null;
  const data = (await r.json()) as { transcript?: { text?: string }[] } | { text?: string }[];
  const segs = Array.isArray(data) ? data : (data.transcript ?? []);
  const text = segs.map((s) => s.text ?? "").join(" ").trim();
  return text ? { text, source: "rapidapi" } : null;
}
