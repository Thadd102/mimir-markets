import { type NextRequest } from "next/server";

/**
 * Extracts the client IP address from request headers for rate-limit bucketing.
 *
 * Precedence:
 * 1. Platform header (`x-vercel-forwarded-for` / `cf-connecting-ip`)
 * 2. `x-real-ip`
 * 3. First hop of `x-forwarded-for`
 *
 * Values are validated for length and charset; malformed values are ignored
 * and fall through to the next source. Valid IPv6 addresses (including
 * compressed and IPv4-mapped forms) are canonicalized to RFC 5952 lowercase
 * compressed form so equivalent spellings share one rate-limit bucket.
 * Returns `undefined` when no valid IP is found so garbage never becomes a
 * bucket key.
 */
export function clientIpFrom(headers: Headers): string | undefined {
  const candidates: Array<string | null | undefined> = [
    headers.get("x-vercel-forwarded-for"),
    headers.get("cf-connecting-ip"),
    headers.get("x-real-ip"),
    headers.get("x-forwarded-for")?.split(",")[0],
  ];

  for (const candidate of candidates) {
    const ip = normalizeIp(candidate);
    if (ip) return ip;
  }

  return undefined;
}

const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6_CHARS_RE = /^[0-9a-fA-F:.]+$/;
const IPV6_GROUP_RE = /^[0-9a-fA-F]{1,4}$/;

function normalizeIp(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 45) return undefined;

  if (IPV4_RE.test(trimmed)) {
    const octets = trimmed.split(".");
    if (octets.every((o) => Number(o) <= 255)) return trimmed;
    return undefined;
  }

  return normalizeIpv6(trimmed);
}

/**
 * Parse and canonicalize an IPv6 address to RFC 5952 lowercase compressed form.
 * Supports `::` compression and an embedded IPv4 suffix (e.g. `::ffff:192.0.2.1`).
 * Returns `undefined` for structurally invalid input such as `:` or `:::::`.
 */
function normalizeIpv6(value: string): string | undefined {
  if (!value.includes(":") || !IPV6_CHARS_RE.test(value)) return undefined;

  let input = value;
  const lastColon = input.lastIndexOf(":");
  const tail = input.slice(lastColon + 1);
  if (tail.includes(".")) {
    if (!IPV4_RE.test(tail)) return undefined;
    const octets = tail.split(".");
    if (!octets.every((o) => Number(o) <= 255)) return undefined;
    const high = ((Number(octets[0]) << 8) | Number(octets[1])).toString(16);
    const low = ((Number(octets[2]) << 8) | Number(octets[3])).toString(16);
    input = `${input.slice(0, lastColon + 1)}${high}:${low}`;
  }

  let groups: string[];
  const halves = input.split("::");
  if (halves.length > 2) return undefined;
  if (halves.length === 2) {
    const left = halves[0] === "" ? [] : halves[0].split(":");
    const right = halves[1] === "" ? [] : halves[1].split(":");
    const missing = 8 - left.length - right.length;
    // `::` must stand for at least one zero group.
    if (missing < 1) return undefined;
    groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  } else {
    groups = input.split(":");
    if (groups.length !== 8) return undefined;
  }

  if (!groups.every((group) => IPV6_GROUP_RE.test(group))) return undefined;
  const canonical = groups.map((group) => Number.parseInt(group, 16).toString(16));

  // Compress the longest run of at least two zero groups (first on a tie).
  let bestStart = -1;
  let bestLen = 1;
  for (let i = 0; i < canonical.length; ) {
    if (canonical[i] !== "0") {
      i += 1;
      continue;
    }
    let j = i;
    while (j < canonical.length && canonical[j] === "0") j += 1;
    if (j - i > bestLen) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }

  if (bestStart === -1) return canonical.join(":");
  const head = canonical.slice(0, bestStart).join(":");
  const rest = canonical.slice(bestStart + bestLen).join(":");
  return `${head}::${rest}`;
}

/**
 * Validates the origin of a browser request to prevent Cross-Site Request Forgery (CSRF).
 * 
 * Mimir's API routes are consumed by both browsers and autonomous agents.
 * Browser requests must be protected from CSRF by ensuring the Origin or Referer
 * exactly matches the host they are targeting.
 * 
 * @returns true if the origin is safe, false if it is a suspected CSRF.
 */
export function verifyBrowserOrigin(req: NextRequest): boolean {
  // Public reads don't mutate state, so CSRF is less of a concern,
  // but if this is called, it assumes the route wants to mutate.
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
    return true;
  }

  const origin = req.headers.get("origin") ?? req.headers.get("referer");
  if (!origin) {
    // Browsers always send Origin on cross-origin POST requests.
    // If it's completely missing, it might be an agent or a very strict privacy extension.
    // But for browser-origin policy on mutating API routes, we require it unless it's a signed action.
    // We handle the "signed action" exemption at the policy layer.
    return false;
  }

  try {
    const originUrl = new URL(origin);
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    
    if (!host) return false;
    
    // Exact match on the hostname
    return originUrl.host === host;
  } catch {
    return false; // Malformed origin
  }
}
