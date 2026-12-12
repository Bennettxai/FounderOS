/**
 * HTML stripping and date parsing utilities.
 */

export function stripHtml(html: string): string {
  let text = html
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  text = text.replace(/<[^>]*>/g, "").replace(/<[^>]*>/g, "");
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Parse a date string safely, returning null for invalid or suspicious dates.
 * Rejects dates before 2000 and dates more than 30 days in the future.
 */
export function parseSafeDate(dateStr: string): string | null {
  if (!dateStr?.trim()) return null;
  try {
    const d = new Date(dateStr.trim());
    if (isNaN(d.getTime())) return null;
    if (d.getTime() > Date.now() + 86400000 * 30) return null;
    if (d.getFullYear() < 2000) return null;
    return d.toISOString();
  } catch {
    return null;
  }
}
