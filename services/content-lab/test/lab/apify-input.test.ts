import { describe, expect, it } from "vitest";
import { APIFY_ACTORS } from "@/modules/scraping/apify.service";

describe("actor inputs match current Apify schemas (M03 W13, GladOS AC-04-3)", () => {
  it("YouTube has no downloadSubtitles", () => {
    expect(APIFY_ACTORS.youtube.buildInput(["h"], 30)).not.toHaveProperty("downloadSubtitles");
  });
  it("X searches from:h -filter:replies with at least 50 items", () => {
    expect(APIFY_ACTORS.twitter.buildInput(["h"], 10)).toEqual({ searchTerms: ["from:h -filter:replies"], maxItems: 50, sort: "Latest" });
  });
  it("LinkedIn uses targetUrls", () => {
    expect(APIFY_ACTORS.linkedin.buildInput(["h"], 5)).toMatchObject({ targetUrls: ["https://www.linkedin.com/in/h/"] });
  });
  it("TikTok does not download covers", () => {
    expect(APIFY_ACTORS.tiktok.buildInput(["h"], 5)).toMatchObject({ shouldDownloadCovers: false, shouldDownloadVideos: false });
  });
  it("Instagram asks for detailed data", () => {
    expect(APIFY_ACTORS.instagram.buildInput(["h"], 5)).toMatchObject({ dataDetailLevel: "detailedData" });
  });
});
