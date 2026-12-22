import { NextResponse } from "next/server";
import {
  RESEARCH_MANIFEST_CACHE_CONTROL,
  buildResearchManifest,
  computeResearchManifestEtag,
  researchManifestEtagMatches,
} from "@/lib/research/manifest";

export const runtime = "nodejs";

export async function GET(
  request: Request = new Request("http://localhost/api/research/manifest"),
): Promise<NextResponse> {
  const body = JSON.stringify(buildResearchManifest());
  const etag = computeResearchManifestEtag(body);
  const headers = {
    "Cache-Control": RESEARCH_MANIFEST_CACHE_CONTROL,
    ETag: etag,
  };

  if (researchManifestEtagMatches(request.headers.get("if-none-match"), etag)) {
    return new NextResponse(null, { status: 304, headers });
  }

  return new NextResponse(body, {
    status: 200,
    headers: {
      ...headers,
      "Content-Type": "application/json",
    },
  });
}
