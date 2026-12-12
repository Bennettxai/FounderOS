/**
 * URL validation utilities — prevents SSRF attacks by blocking requests to
 * private IPs, loopback addresses, link-local addresses, and cloud metadata endpoints.
 */

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.google",
  "metadata.azure.internal",
]);

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) {
    return false;
  }

  const [a, b] = parts as [number, number, number, number];

  if (a === 127) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 0) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224 && a <= 239) return true;
  if (a >= 240) return true;

  return false;
}

function isPrivateIPv6(host: string): boolean {
  const ip = host.replace(/^\[|\]$/g, "");

  if (ip === "::1" || ip === "0:0:0:0:0:0:0:1") return true;
  if (ip === "::" || ip === "0:0:0:0:0:0:0:0") return true;
  if (ip.toLowerCase().startsWith("fe80:")) return true;
  if (/^f[cd]/i.test(ip)) return true;

  const v4Mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4Mapped?.[1]) return isPrivateIPv4(v4Mapped[1]);

  return false;
}

export function validateUrl(rawUrl: string): {
  safe: boolean;
  reason?: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { safe: false, reason: "Invalid URL" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { safe: false, reason: `Blocked protocol: ${parsed.protocol}` };
  }

  const hostname = parsed.hostname.toLowerCase();

  if (BLOCKED_HOSTNAMES.has(hostname)) {
    return { safe: false, reason: `Blocked hostname: ${hostname}` };
  }

  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) {
    if (isPrivateIPv4(hostname)) {
      return { safe: false, reason: `Blocked private IP: ${hostname}` };
    }
  }

  if (hostname.includes(":")) {
    if (isPrivateIPv6(hostname)) {
      return { safe: false, reason: `Blocked private IPv6: ${hostname}` };
    }
  }

  if (
    /^0x[0-9a-f]+$/i.test(hostname) ||
    /^\d{8,}$/.test(hostname) ||
    /^0\d+$/.test(hostname)
  ) {
    return { safe: false, reason: `Blocked encoded IP: ${hostname}` };
  }

  if (parsed.username || parsed.password) {
    return { safe: false, reason: "URLs with credentials are not allowed" };
  }

  return { safe: true };
}

export function assertSafeUrl(rawUrl: string): void {
  const result = validateUrl(rawUrl);
  if (!result.safe) {
    throw new Error(`SSRF blocked: ${result.reason}`);
  }
}

const MAX_REDIRECTS = 5;

export async function safeFetch(
  url: string,
  init?: RequestInit,
): Promise<Response> {
  assertSafeUrl(url);

  let currentUrl = url;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const response = await fetch(currentUrl, {
      ...init,
      redirect: "manual",
    });

    if (response.status < 300 || response.status >= 400) {
      return response;
    }

    const location = response.headers.get("location");
    if (!location) {
      return response;
    }

    const resolved = new URL(location, currentUrl).href;
    assertSafeUrl(resolved);
    currentUrl = resolved;
  }

  throw new Error(`SSRF blocked: too many redirects (max ${MAX_REDIRECTS})`);
}
