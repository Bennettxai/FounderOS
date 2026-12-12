import { describe, expect, it } from "vitest";
import { AI_LEXICON, canonicalKey, canonicalUrl, containMatch, familyVersionNear, hfFamily, LAUNCH_RE, matchEvent, mentions, nameFromTitle } from "@/modules/lab/radar/names";

describe("Radar names and keys (M03-S13, GladOS 05 §6.1, §6.2)", () => {
  it("canonicalKey: the spec's table", () => {
    expect(canonicalKey("Introducing GPT-6 Astra: our smartest model")).toBe("gpt-6-astra");
    expect(canonicalKey("gpt6 astra")).toBe("gpt-6-astra");
    expect(canonicalKey("Anthropic Claude Opus 5.5")).toBe("claude-opus-5.5");
    expect(canonicalKey("DeepSeek R1")).toBe("deepseek-r1");
    expect(canonicalKey("Introducing Mistral Large 4")).toBe("mistral-large-4");
  });

  it("nameFromTitle drops the launch verb and the subtitle, and refuses sentences", () => {
    expect(nameFromTitle("Introducing GPT-6 Astra: our smartest model")).toBe("GPT-6 Astra");
    expect(nameFromTitle("Show HN: Inkling 2 Mini (open weights)")).toBe("Inkling 2 Mini");
    expect(nameFromTitle("Say hello to Claude Opus 5.5 | Anthropic")).toBe("Claude Opus 5.5");
    expect(nameFromTitle("how we think about safety and why it matters for everyone")).toBeNull();
    expect(nameFromTitle("this is all lower case")).toBeNull();
  });

  it("hfFamily drops size, tuning and quant tokens", () => {
    expect(hfFamily("Qwen/Qwen4-32B-Instruct-AWQ")).toBe("qwen4");
    expect(hfFamily("thinkingmachines/Inkling-2-Mini")).toBe("inkling-2-mini");
    expect(canonicalKey(hfFamily("unsloth/Inkling-2-Mini-GGUF"))).toBe("inkling-2-mini");
  });

  it("the lexicon and the launch phrase", () => {
    expect(AI_LEXICON.test("Agent swarm trying to solve P vs. NP")).toBe(true);
    expect(AI_LEXICON.test("Whatever became of holography?")).toBe(false);
    expect(LAUNCH_RE.test("Introducing Mistral Large 4")).toBe(true);
    expect(LAUNCH_RE.test("Sophos cuts threat investigation time by 96% with OpenAI Daybreak")).toBe(false);
  });

  it("canonical URLs ignore www, query, hash and a trailing slash", () => {
    expect(canonicalUrl("https://www.Anthropic.com/news/claude-opus-5-5/?utm=x#top")).toBe("anthropic.com/news/claude-opus-5-5");
    expect(canonicalUrl("not a url")).toBeNull();
  });
});

describe("matchEvent (GladOS 05 §6.3)", () => {
  const ev = (id: string, key: string, extra: Partial<{ aliases: string[]; urls: string[]; repos: string[]; firstSeenAt: string }> = {}) => ({ id, key, aliases: [], urls: [], repos: [], firstSeenAt: "2026-11-20T08:00:00.000Z", ...extra });
  const at = "2026-11-20T12:00:00.000Z";

  it("R4 contain: the spec's table", () => {
    expect(containMatch("opus-5.5", "claude-opus-5.5")).toBe(true);
    expect(containMatch("gpt-6", "gpt-6-astra")).toBe(true);
    expect(containMatch("gpt-6-mini", "gpt-6")).toBe(false);
    expect(containMatch("gpt-6.1", "gpt-6")).toBe(false);
    expect(containMatch("claude", "claude-opus-5.5")).toBe(false);
  });

  it("rules in order: key or alias, URL, repo, contain within 14 days", () => {
    const events = [ev("a", "gpt-6-astra", { aliases: ["astra"], urls: ["openai.com/index/gpt-6-astra"] }), ev("b", "inkling-2-mini", { repos: ["hf:inkling-2-mini"] })];
    expect(matchEvent({ key: "astra", url: null, repo: null, at }, events)).toEqual({ id: "a", rule: "key" });
    expect(matchEvent({ key: null, url: "https://www.openai.com/index/gpt-6-astra/", repo: null, at }, events)).toEqual({ id: "a", rule: "url" });
    expect(matchEvent({ key: "something-else", url: null, repo: "hf:inkling-2-mini", at }, events)).toEqual({ id: "b", rule: "repo" });
    expect(matchEvent({ key: "gpt-6", url: null, repo: null, at }, events)).toEqual({ id: "a", rule: "contain" });
    expect(matchEvent({ key: "gpt-6", url: null, repo: null, at: "2026-12-10T00:00:00.000Z" }, events)).toBeNull();
    expect(matchEvent({ key: "gpt-6-mini", url: null, repo: null, at }, events)).toBeNull();
  });

  it("coverage rules C1 (name as whole words) and C2 (family and version within 40 characters)", () => {
    expect(mentions("I spent 10 hours with GPT-6 Astra this week", "gpt-6-astra")).toBe(true);
    expect(mentions("gpt 6 astral projection", "gpt-6-astra")).toBe(false);
    expect(familyVersionNear("Claude's new Opus is out, version 5.5 tested", "claude-opus-5.5")).toBe(true);
    expect(familyVersionNear("Claude is great. Opus is a word. Much later in a long caption we talk about 5.5 things", "claude-opus-5.5")).toBe(false);
  });
});
