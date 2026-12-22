import { NextRequest } from "next/server";

import { clientIpFrom } from "@/lib/api/origin";
import { handlePerformanceGet } from "@/lib/server/performance-route-handler";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ address: string }> },
) {
  const { address } = await params;
  return handlePerformanceGet(address, {
    ip: clientIpFrom(request.headers),
  });
}
