/**
 * Public research manifest: supported adapters and category policies.
 *
 * The manifest is deterministic and derived only from module constants, so it
 * can be served with a public cache policy and a content-derived ETag. The
 * ETag changes whenever an adapter or category policy changes.
 */

import { createHash } from "node:crypto";

import { RESEARCH_ADAPTERS, type ResearchAdapterManifest } from "./adapters";
import { CATEGORY_POLICIES, type CategoryPolicy } from "./categories";

export const RESEARCH_MANIFEST_SCHEMA_VERSION = 1 as const;

export const RESEARCH_MANIFEST_CACHE_CONTROL =
  "public, s-maxage=300, stale-while-revalidate=600" as const;

export interface ResearchManifest {
  schemaVersion: typeof RESEARCH_MANIFEST_SCHEMA_VERSION;
  adapters: readonly ResearchAdapterManifest[];
  categories: readonly CategoryPolicy[];
}

export function buildResearchManifest(
  adapters: readonly ResearchAdapterManifest[] = RESEARCH_ADAPTERS,
  categories: readonly CategoryPolicy[] = CATEGORY_POLICIES,
): ResearchManifest {
  return {
    schemaVersion: RESEARCH_MANIFEST_SCHEMA_VERSION,
    adapters,
    categories,
  };
}

/** Weak ETag derived from the exact serialized manifest body. */
export function computeResearchManifestEtag(serializedBody: string): string {
  const digest = createHash("sha256").update(serializedBody).digest("hex").slice(0, 16);
  return `W/"research-manifest-v${RESEARCH_MANIFEST_SCHEMA_VERSION}-${digest}"`;
}

/**
 * Weak comparison of an If-None-Match header against an ETag, per RFC 9110:
 * comma-separated entity tags, optional `W/` prefix, and `*` wildcard.
 */
export function researchManifestEtagMatches(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const tokens = ifNoneMatch.split(",").map((token) => token.trim());
  if (tokens.includes("*")) return true;
  const normalize = (value: string) => value.replace(/^W\//, "");
  const target = normalize(etag);
  return tokens.some((token) => normalize(token) === target);
}
