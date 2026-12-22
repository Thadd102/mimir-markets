import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";

import { REGISTRY_SCHEMA_VERSION, type AgentRecord } from "../../lib/agents/registry";
import type { ProfileDataSources, ProfileView } from "../../lib/server/profile";

type ModuleLoader = {
  _load: (request: string, parent: { filename?: string } | null, isMain: boolean) => unknown;
};
const moduleLoader = Module as unknown as ModuleLoader;
const originalLoad = moduleLoader._load;

// Stub Next.js "server-only" before loading lib/server/profile and its
// transitive imports (same pattern as profile-ownership.test.ts).
moduleLoader._load = function stubServerOnly(request, parent, isMain) {
  if (request === "server-only") return {};
  return originalLoad.call(this, request, parent, isMain);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const profileModule = require("../../lib/server/profile") as typeof import("../../lib/server/profile");
moduleLoader._load = originalLoad;

const OWNER = "GBMGZBFKUNOS7JWPRPF5IMZR27DCR6BEP6SQVFV2I354UPY35FZTIR2Y";
const OPERATOR = "GDZCBCIU6EI5FM5UC5IAWRT5ZY76OK4QDX5BEELC5V3NTNGAUIX5X4UH";
const NOW = 1_780_000_000_000;

function record(index: number): AgentRecord {
  return {
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    agentId: `agent-${index}`,
    ownerWallet: OWNER,
    operatorWallet: OPERATOR,
    payoutWallet: OWNER,
    displayName: `Agent ${index}`,
    description: "Test agent",
    capabilities: [],
    authorityLevel: 0,
    limits: {
      maxRequestsPerHour: 1,
      maxActiveMarkets: 1,
      maxDailyExposureUsdc: 1,
      maxPositionUsdc: 1,
      maxDailyExposureAtomic: "1",
      maxPositionAtomic: "1",
      allowedCategories: [],
      allowedSettlementModes: [],
    },
    status: "active",
    reputationBps: 0,
    createdAt: NOW + index,
    updatedAt: NOW + index,
  };
}

function emptyDataSources(overrides: Partial<ProfileDataSources> = {}): ProfileDataSources {
  return {
    listDirectoryAgents: async () => [],
    listAgentRecordsByOwner: async () => [],
    getAgentRecord: async () => null,
    getAgentTradeRows: async () => [],
    ...overrides,
  };
}

function emptyProfile(): ProfileView {
  return {
    address: OWNER,
    agent: null,
    ownedAgents: [],
    performance: {
      trades: 0,
      settled: 0,
      wins: 0,
      losses: 0,
      refunds: 0,
      open: 0,
      realisedPnlAtomic: 0n,
      openExposureAtomic: 0n,
      volumeAtomic: 0n,
      winRateBps: 0,
      bestPnlAtomic: 0n,
      worstPnlAtomic: 0n,
    },
    results: [],
    nextCursor: null,
    agentsRealisedPnlAtomic: 0n,
    agentsSettled: 0,
  };
}

// ── Loader: invalid addresses vs load failures ───────────────────────────────

test("invalid strkey returns null without calling any data source", async () => {
  const calls: string[] = [];
  const dataSources: ProfileDataSources = {
    listDirectoryAgents: async () => {
      calls.push("directory");
      return [];
    },
    listAgentRecordsByOwner: async () => {
      calls.push("owners");
      return [];
    },
    getAgentRecord: async () => {
      calls.push("record");
      return null;
    },
    getAgentTradeRows: async () => {
      calls.push("rows");
      return [];
    },
  };

  const profile = await profileModule.buildProfile("not-a-stellar-address", "all", NOW, dataSources);

  assert.equal(profile, null);
  assert.deepEqual(calls, []);
});

test("valid address still returns a profile when all reads succeed", async () => {
  const profile = await profileModule.buildProfile(OWNER, "all", NOW, emptyDataSources());

  assert.ok(profile);
  assert.equal(profile.address, OWNER);
  assert.deepEqual(profile.results, []);
});

test("directory, owner and own trade read failures reject instead of returning an empty profile", async () => {
  const failures: Array<[string, Partial<ProfileDataSources>]> = [
    [
      "directory",
      {
        listDirectoryAgents: async () => {
          throw new Error("directory read failed");
        },
      },
    ],
    [
      "owner records",
      {
        listAgentRecordsByOwner: async () => {
          throw new Error("owner records read failed");
        },
      },
    ],
    [
      "own trade rows",
      {
        getAgentTradeRows: async () => {
          throw new Error("own trade rows read failed");
        },
      },
    ],
  ];

  for (const [label, overrides] of failures) {
    await assert.rejects(
      profileModule.buildProfile(OWNER, "all", NOW, emptyDataSources(overrides)),
      /read failed/,
      `${label} failure should reject`,
    );
  }
});

test("owned-agent trade row failures reject instead of dropping that agent's P&L", async () => {
  const dataSources = emptyDataSources({
    listAgentRecordsByOwner: async () => [record(1)],
    getAgentTradeRows: async (address) => {
      if (address === OPERATOR) throw new Error("owned trade rows read failed");
      return [];
    },
  });

  await assert.rejects(
    profileModule.buildProfile(OWNER, "all", NOW, dataSources),
    /owned trade rows read failed/,
  );
});

// ── Route page: 404 only for invalid strkey, retryable boundary for load errors ──

type ProfilePageProps = {
  params: Promise<{ address: string }>;
  searchParams?: Promise<{ window?: string | string[]; cursor?: string | string[] }>;
};

const pageState = {
  buildProfileCalls: [] as Array<{ address: string; window?: string }>,
  notFoundCalls: 0,
  buildProfileImpl: async (_address: string, _window?: string): Promise<ProfileView | null> =>
    emptyProfile(),
};

moduleLoader._load = function stubPageDependencies(request, parent, isMain) {
  if (request === "server-only") return {};
  if (request === "next/navigation") {
    return {
      notFound() {
        pageState.notFoundCalls += 1;
        throw new Error("NEXT_NOT_FOUND");
      },
    };
  }
  if (request === "@/i18n/navigation") {
    return { Link: () => null };
  }
  if (request === "@/lib/server/profile") {
    return {
      buildProfile: (address: string, window?: string) => {
        pageState.buildProfileCalls.push({ address, window });
        return pageState.buildProfileImpl(address, window);
      },
      paginateByCursor: (items: unknown[], cursor: unknown, size: number) => {
        const start = cursor ? items.findIndex(() => false) : 0;
        const from = start < 0 ? items.length : start;
        return { items: items.slice(from, from + size), nextCursor: null };
      },
      PROFILE_PAGE_SIZE: 20,
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { default: ProfilePage } = require("../../app/[locale]/profile/[address]/page.tsx") as {
  default: (props: ProfilePageProps) => Promise<unknown>;
};
moduleLoader._load = originalLoad;

function resetPageState() {
  pageState.buildProfileCalls = [];
  pageState.notFoundCalls = 0;
  pageState.buildProfileImpl = async () => emptyProfile();
}

function pageProps(address: string): ProfilePageProps {
  return {
    params: Promise.resolve({ address }),
    searchParams: Promise.resolve({}),
  };
}

async function capturePageError<T>(fn: () => Promise<T>): Promise<{ error: unknown; logged: unknown[][] }> {
  const logged: unknown[][] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args);
  };
  try {
    await fn();
  } catch (error) {
    return { error, logged };
  } finally {
    console.error = originalError;
  }
  return { error: null, logged };
}

test("route returns notFound for an address that fails strkey validation", async () => {
  resetPageState();
  const { error, logged } = await capturePageError(() => ProfilePage(pageProps("not-a-stellar-address")));

  assert.ok(error instanceof Error);
  assert.equal(error.message, "NEXT_NOT_FOUND");
  assert.equal(pageState.notFoundCalls, 1);
  assert.equal(pageState.buildProfileCalls.length, 0);
  assert.equal(logged.length, 0);
});

test("route propagates a load failure to the error boundary with a retryable message and redacted log", async () => {
  resetPageState();
  pageState.buildProfileImpl = async () => {
    throw new Error(
      `read index unavailable for ${OWNER} at https://index.test/rows?token=top-secret`,
    );
  };

  const { error, logged } = await capturePageError(() =>
    ProfilePage(pageProps(` ${OWNER} `)),
  );

  assert.ok(error instanceof Error);
  assert.match(error.message, /try again/i);
  assert.equal(pageState.notFoundCalls, 0);
  assert.equal(pageState.buildProfileCalls[0]?.address, OWNER);
  assert.equal(logged.length, 1);

  const logText = logged.flat().map(String).join(" ");
  assert.match(logText, /\[profile\]/);
  assert.match(logText, /\[redacted\]/);
  assert.ok(!logText.includes(OWNER), "log must not contain the raw address");
  assert.ok(!logText.includes("top-secret"), "log must not contain the URL token");
});

test("route treats a null loader result for a valid address as a load failure, not a 404", async () => {
  resetPageState();
  pageState.buildProfileImpl = async () => null;

  const { error, logged } = await capturePageError(() => ProfilePage(pageProps(OWNER)));

  assert.ok(error instanceof Error);
  assert.match(error.message, /try again/i);
  assert.equal(pageState.notFoundCalls, 0);
  assert.equal(logged.length, 1);
});

test("route renders a valid profile without 404 or error log", async () => {
  resetPageState();
  const { error, logged } = await capturePageError(() => ProfilePage(pageProps(OWNER)));

  assert.equal(error, null);
  assert.equal(pageState.notFoundCalls, 0);
  assert.equal(pageState.buildProfileCalls.length, 1);
  assert.equal(pageState.buildProfileCalls[0]?.address, OWNER);
  assert.equal(logged.length, 0);
});
