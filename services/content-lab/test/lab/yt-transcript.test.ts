import { describe, expect, it } from "vitest";
import { fetchYouTubeTranscript, timedTextToPlain, videoIdOf } from "@/modules/lab/transcribe/youtube";

// Fixtures in the documented shapes (watch page captionTracks, timedtext XML, RapidAPI segments).
const WATCH = `<html><script>var ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=abcdefghijk\\u0026lang=en","languageCode":"en","kind":"asr"}]}}};</script></html>`;
const XML = `<?xml version="1.0"?><transcript><text start="0" dur="2">I built an agent</text><text start="2" dur="2">that answers &amp;quot;my&amp;quot; email</text></transcript>`;
const res = (body: string, status = 200) => ({ ok: status < 400, status, text: async () => body, json: async () => JSON.parse(body) });

describe("YouTube transcripts in the Nest service (M03 W16)", () => {
  it("reads caption tracks first", async () => {
    const seen: string[] = [];
    const f = async (url: string) => (seen.push(url), url.includes("watch") ? res(WATCH) : res(XML));
    const out = await fetchYouTubeTranscript("abcdefghijk", f as never);
    expect(out?.source).toBe("captions");
    expect(out?.text).toBe('I built an agent that answers &quot;my&quot; email'.replace(/&quot;/g, '"'));
    expect(seen[1]).toBe("https://www.youtube.com/api/timedtext?v=abcdefghijk&lang=en");
  });
  it("falls back to RapidAPI with a key, and to null without", async () => {
    const f = async (url: string) => (url.includes("rapidapi") ? res(JSON.stringify([{ text: "hello" }, { text: "world" }])) : res("<html></html>"));
    expect(await fetchYouTubeTranscript("abcdefghijk", f as never, "rk")).toEqual({ text: "hello world", source: "rapidapi" });
    expect(await fetchYouTubeTranscript("abcdefghijk", f as never)).toBeNull();
  });
  it("ids and XML", () => {
    expect(videoIdOf("https://www.youtube.com/shorts/abcdefghijk")).toBe("abcdefghijk");
    expect(videoIdOf("https://youtu.be/abcdefghijk?t=3")).toBe("abcdefghijk");
    expect(timedTextToPlain(XML)).toContain("I built an agent");
  });
});
