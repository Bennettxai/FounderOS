/**
 * RSS/Atom feed parser for CINTEL backend.
 * Uses fast-xml-parser for safe, reliable XML parsing.
 * Replaces regex-based parsers that are vulnerable to ReDoS.
 */

import { XMLParser } from "fast-xml-parser";

export const MAX_FEED_SIZE = 5 * 1024 * 1024; // 5MB
export const MAX_ITEMS_PER_FEED = 500;

export interface FeedItem {
  title: string;
  link: string;
  description?: string;
  pubDate?: string;
  imageUrl?: string;
  creator?: string;
}

export interface ParsedFeed {
  items: FeedItem[];
  feedTitle: string | null;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  // fast-xml-parser 5 types this as string | MatcherView; with the default
  // jPath: true it is the dotted path string.
  isArray: (_name: string, jpath: unknown) => {
    return jpath === "rss.channel.item" || jpath === "feed.entry";
  },
  processEntities: true,
  trimValues: true,
});

type XmlObject = Record<string, unknown>;

function extractAtomLink(linkField: unknown): string {
  if (typeof linkField === "string") return linkField.trim();
  if (Array.isArray(linkField)) {
    const alt = (linkField as XmlObject[]).find(
      (l) => (l as XmlObject)["@_rel"] === "alternate",
    );
    const found = alt ?? linkField[0];
    if (!found || typeof found !== "object") return "";
    const obj = found as XmlObject;
    return String(obj["@_href"] ?? obj["#text"] ?? "");
  }
  if (linkField && typeof linkField === "object") {
    const obj = linkField as XmlObject;
    return String(obj["@_href"] ?? obj["#text"] ?? "");
  }
  return "";
}

function extractText(field: unknown): string {
  if (typeof field === "string") return field;
  if (typeof field === "number") return String(field);
  if (field && typeof field === "object") {
    return String((field as XmlObject)["#text"] ?? "");
  }
  return "";
}

function extractImageUrl(item: XmlObject): string | undefined {
  const mediaThumbnail =
    item["media:thumbnail"] ??
    (item["media:group"] as XmlObject | undefined)?.["media:thumbnail"];
  if (mediaThumbnail) {
    const url =
      typeof mediaThumbnail === "string"
        ? mediaThumbnail
        : (mediaThumbnail as XmlObject)["@_url"];
    if (url) return String(url);
  }

  const mediaContent =
    item["media:content"] ??
    (item["media:group"] as XmlObject | undefined)?.["media:content"];
  if (mediaContent) {
    const entries = Array.isArray(mediaContent)
      ? (mediaContent as XmlObject[])
      : [mediaContent as XmlObject];
    for (const mc of entries) {
      const type = String(mc["@_type"] ?? mc["@_medium"] ?? "");
      const url = mc["@_url"];
      if (url && (type.startsWith("image") || type === "image")) {
        return String(url);
      }
    }
  }

  const enclosure = item["enclosure"];
  if (enclosure) {
    const entries = Array.isArray(enclosure)
      ? (enclosure as XmlObject[])
      : [enclosure as XmlObject];
    for (const enc of entries) {
      const type = String(enc["@_type"] ?? "");
      const url = enc["@_url"];
      if (url && type.startsWith("image")) {
        return String(url);
      }
    }
  }

  try {
    const linkStr = extractText(item["link"]) || extractAtomLink(item["link"]);
    if (linkStr) {
      const parsed = new URL(linkStr);
      if (
        parsed.hostname.includes("youtube.com") ||
        parsed.hostname.includes("youtu.be")
      ) {
        const videoId =
          parsed.searchParams.get("v") ||
          (parsed.hostname.includes("youtu.be")
            ? parsed.pathname.slice(1)
            : null);
        if (videoId && videoId.length >= 8) {
          return `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
        }
      }
    }
  } catch {
    /* skip */
  }

  return undefined;
}

export function parseRSSFeed(xml: string): ParsedFeed {
  const parsed = xmlParser.parse(xml) as XmlObject;
  const items: FeedItem[] = [];
  let feedTitle: string | null = null;

  // RSS 2.0
  const channel = (parsed["rss"] as XmlObject | undefined)?.["channel"];
  if (channel && typeof channel === "object") {
    const ch = channel as XmlObject;
    feedTitle = extractText(ch["title"]).trim() || null;
    const rssItems = ch["item"];
    const itemArray = Array.isArray(rssItems)
      ? (rssItems as XmlObject[])
      : rssItems && typeof rssItems === "object"
        ? [rssItems as XmlObject]
        : [];

    for (const item of itemArray) {
      const title = extractText(item["title"]).trim();
      const link =
        extractText(item["link"]).trim() || extractAtomLink(item["link"]);
      const description =
        extractText(item["description"] ?? item["summary"]).trim() || undefined;
      const pubDate =
        extractText(
          item["pubDate"] ?? item["published"] ?? item["updated"],
        ).trim() || undefined;
      const imageUrl = extractImageUrl(item);
      const creator = extractText(item["dc:creator"]).trim() || undefined;

      if (title && link) {
        items.push({ title, link, description, pubDate, imageUrl, creator });
      }
    }
  }

  // Atom
  if (items.length === 0) {
    const feed = parsed["feed"] as XmlObject | undefined;
    if (feed && typeof feed === "object") {
      if (!feedTitle) {
        feedTitle = extractText(feed["title"]).trim() || null;
      }
      const entries = feed["entry"];
      const entryArray = Array.isArray(entries)
        ? (entries as XmlObject[])
        : entries && typeof entries === "object"
          ? [entries as XmlObject]
          : [];

      for (const entry of entryArray) {
        const title = extractText(entry["title"]).trim();
        const link = extractAtomLink(entry["link"]);
        const description =
          extractText(entry["summary"] ?? entry["content"]).trim() || undefined;
        const pubDate =
          extractText(entry["published"] ?? entry["updated"]).trim() ||
          undefined;
        const imageUrl = extractImageUrl(entry);

        if (title && link) {
          items.push({ title, link, description, pubDate, imageUrl });
        }
      }
    }
  }

  return { items: items.slice(0, MAX_ITEMS_PER_FEED), feedTitle };
}

export interface YouTubeVideo {
  videoId: string;
  title: string;
  url: string;
  description: string;
  thumbnailUrl: string;
  publishedAt: string;
  viewCount: number;
}

export function parseYouTubeAtom(xml: string): YouTubeVideo[] {
  const parsed = xmlParser.parse(xml) as XmlObject;
  const feed = parsed["feed"] as XmlObject | undefined;
  if (!feed) return [];

  const entries = feed["entry"];
  const entryArray = Array.isArray(entries)
    ? (entries as XmlObject[])
    : entries && typeof entries === "object"
      ? [entries as XmlObject]
      : [];
  const videos: YouTubeVideo[] = [];

  for (const entry of entryArray) {
    const videoId = extractText(entry["yt:videoId"]).trim();
    const title = extractText(entry["title"]).trim();
    const link = extractAtomLink(entry["link"]);
    const url =
      link || (videoId ? `https://www.youtube.com/watch?v=${videoId}` : "");
    const publishedAt = extractText(entry["published"]).trim();

    const mediaGroup = (entry["media:group"] as XmlObject | undefined) ?? {};
    const description = extractText(mediaGroup["media:description"]).trim();
    const thumbnailObj = mediaGroup["media:thumbnail"];
    const thumbnailUrl =
      thumbnailObj && typeof thumbnailObj === "object"
        ? String((thumbnailObj as XmlObject)["@_url"] ?? "")
        : "";

    const community =
      (mediaGroup["media:community"] as XmlObject | undefined) ?? {};
    const stats =
      (community["media:statistics"] as XmlObject | undefined) ?? {};
    const viewCount = parseInt(String(stats["@_views"] ?? "0"), 10);

    if (videoId && title) {
      videos.push({
        videoId,
        title,
        url,
        description,
        thumbnailUrl,
        publishedAt,
        viewCount,
      });
    }
  }

  return videos;
}
