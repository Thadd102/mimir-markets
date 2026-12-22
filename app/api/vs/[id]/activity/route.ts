import { NextRequest, NextResponse } from "next/server";

import {
  parseInviteKey,
  parsePositiveIntegerParam,
} from "@/lib/server/api-validation";
import { apiError, type ApiErrorResult } from "@/lib/api/errors";
import { clientIpFrom } from "@/lib/api/origin";
import { authorizeRequest } from "@/lib/api/policy";
import { readContractActivity } from "@/lib/server/contract-activity";
import { getVsDetailSnapshot, getVsWithInvite } from "@/lib/server/vs-index";
import { VS_CACHE_HEADERS } from "@/lib/server/vs-cache";

export const dynamic = "force-dynamic";

/**
 * Errors are never stored: the invite key travels in a header, so a cached 404
 * for this URL could otherwise be replayed to a reader who holds the key.
 */
function refuse(err: ApiErrorResult) {
  return NextResponse.json(err.body, {
    status: err.status,
    headers: { ...err.headers, "Cache-Control": "no-store" },
  });
}

/** The market, or null when it does not exist or this caller may not see it. */
async function readVisibleVs(vsId: number, inviteKey: string) {
  if (inviteKey) return getVsWithInvite(vsId, inviteKey);
  const { item } = await getVsDetailSnapshot(vsId);
  // A private claim the index has not seen yet comes back straight from the contract.
  return item?.is_private || item?.visibility === "private" ? null : item;
}

/** Created / challenged / resolved timeline for one market, newest first. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const vsId = parsePositiveIntegerParam(id);
    if (!vsId) {
      return refuse(apiError("invalid_request", "Invalid VS id", { field: "id" }));
    }

    const inviteKey = parseInviteKey(request.headers.get("x-invite-key"));
    if (inviteKey === null) {
      return refuse(apiError("invalid_request", "Invalid invite key", { field: "x-invite-key" }));
    }

    // Every request can cost a multi-page event scan, and invite keys are
    // guessable by brute force if guesses are free.
    const gate = await authorizeRequest("public_read", {
      route: "/api/vs/[id]/activity",
      ip: clientIpFrom(request.headers),
    });
    if (!gate.allowed && gate.error) return refuse(gate.error);

    if (!(await readVisibleVs(vsId, inviteKey))) {
      return refuse(apiError("not_found", "VS not found"));
    }

    const scan = await readContractActivity();
    // A failed scan comes back empty with no ledger. Reporting it as `rows: []`
    // would make the client drop the timeline it already has.
    if (scan.latestLedger === 0) {
      return refuse(apiError("upstream_unavailable", "VS activity is temporarily unavailable"));
    }

    return NextResponse.json(
      // The scan covers the whole contract, other private markets included.
      { rows: scan.rows.filter((row) => row.claimId === vsId) },
      {
        headers: {
          ...(inviteKey ? { "Cache-Control": "private, no-store" } : VS_CACHE_HEADERS),
          Vary: "x-invite-key",
        },
      }
    );
  } catch {
    return refuse(apiError("internal_error", "Unable to load VS activity"));
  }
}
