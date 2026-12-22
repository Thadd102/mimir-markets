import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";

import Artifact, {
  deriveArtifactSerial,
  resolveArtifactSerial,
} from "../../components/Artifact";
import {
  CreateAgentForm,
  deriveInitialAvatarSeed,
  generateRandomAvatarSeed,
} from "../../components/agents/CreateAgentForm";

function withForbiddenMathRandom<T>(fn: () => T): T {
  const originalRandom = Math.random;
  Math.random = () => {
    throw new Error("Math.random must not be called during render");
  };
  try {
    return fn();
  } finally {
    Math.random = originalRandom;
  }
}

test("Artifact: SSR serial={true} is deterministic and never calls Math.random", () => {
  const first = withForbiddenMathRandom(() =>
    renderToString(
      React.createElement(Artifact, { serial: true, children: "Sealed dossier" }),
    ),
  );
  const second = withForbiddenMathRandom(() =>
    renderToString(
      React.createElement(Artifact, { serial: true, children: "Sealed dossier" }),
    ),
  );

  assert.equal(first, second);
  assert.match(first, /PV-[0-9A-F]{8}/);
});

test("Artifact: explicit id prop derives a stable serial and sibling instances get distinct serials", () => {
  const withExplicitId = withForbiddenMathRandom(() =>
    renderToString(
      React.createElement(Artifact, {
        serial: true,
        id: "claim-ticket-42",
        children: "Claim ticket",
      }),
    ),
  );
  const expectedSerial = deriveArtifactSerial("claim-ticket-42");
  assert.match(expectedSerial, /^PV-[0-9A-F]{8}$/);
  assert.ok(withExplicitId.includes(expectedSerial));

  const siblings = withForbiddenMathRandom(() =>
    renderToString(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(Artifact, { serial: true, children: "First" }),
        React.createElement(Artifact, { serial: true, children: "Second" }),
      ),
    ),
  );
  const matches = siblings.match(/PV-[0-9A-F]{8}/g) ?? [];
  assert.equal(matches.length, 2);
  assert.notEqual(matches[0], matches[1]);
});

test("Artifact: custom serial string is preserved and false/empty serials omit the serial badge", () => {
  const custom = withForbiddenMathRandom(() =>
    renderToString(
      React.createElement(Artifact, { serial: "PV-CUSTOM-01", children: "Custom" }),
    ),
  );
  assert.ok(custom.includes("PV-CUSTOM-01"));

  const disabled = withForbiddenMathRandom(() =>
    renderToString(
      React.createElement(Artifact, { serial: false, children: "Plain" }),
    ),
  );
  assert.doesNotMatch(disabled, /PV-[0-9A-F]{8}/);

  const empty = withForbiddenMathRandom(() =>
    renderToString(
      React.createElement(Artifact, { serial: "", children: "Empty" }),
    ),
  );
  assert.doesNotMatch(empty, /PV-[0-9A-F]{8}/);
});

test("resolveArtifactSerial and deriveArtifactSerial handle boundary inputs", () => {
  assert.equal(resolveArtifactSerial(false, ":r0:"), null);
  assert.equal(resolveArtifactSerial(undefined, ":r0:"), null);
  assert.equal(resolveArtifactSerial("", ":r0:"), null);
  assert.equal(resolveArtifactSerial("DOC-99", ":r0:"), "DOC-99");
  assert.equal(resolveArtifactSerial(true, ":r0:"), deriveArtifactSerial(":r0:"));

  // Blank or whitespace-only stableId still yields a valid deterministic serial.
  const blankA = deriveArtifactSerial("");
  const blankB = deriveArtifactSerial("   ");
  assert.match(blankA, /^PV-[0-9A-F]{8}$/);
  assert.equal(blankA, blankB);
});

test("CreateAgentForm: SSR initial avatar seed is deterministic and never calls Math.random", () => {
  const first = withForbiddenMathRandom(() =>
    renderToString(React.createElement(CreateAgentForm)),
  );
  const second = withForbiddenMathRandom(() =>
    renderToString(React.createElement(CreateAgentForm)),
  );

  assert.equal(first, second);
  assert.match(
    first,
    /https:\/\/api\.dicebear\.com\/9\.x\/open-peeps\/svg\?seed=mimir-agent-[a-z0-9]{8}-[a-z0-9]{6}/,
  );
});

test("CreateAgentForm: sibling instances derive distinct deterministic initial seeds", () => {
  const markup = withForbiddenMathRandom(() =>
    renderToString(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(CreateAgentForm),
        React.createElement(CreateAgentForm),
      ),
    ),
  );

  const seeds = [...markup.matchAll(/seed=(mimir-agent-[a-z0-9]{8}-[a-z0-9]{6})/g)].map(
    (match) => match[1],
  );
  assert.equal(seeds.length, 2);
  assert.notEqual(seeds[0], seeds[1]);
});

test("deriveInitialAvatarSeed handles boundary inputs deterministically", () => {
  const emptySeed = deriveInitialAvatarSeed("");
  const whitespaceSeed = deriveInitialAvatarSeed("   ");
  assert.match(emptySeed, /^[a-z0-9]{8}$/);
  assert.equal(emptySeed, whitespaceSeed);

  const seedA = deriveInitialAvatarSeed(":r0:");
  const seedB = deriveInitialAvatarSeed(":r1:");
  assert.match(seedA, /^[a-z0-9]{8}$/);
  assert.match(seedB, /^[a-z0-9]{8}$/);
  assert.notEqual(seedA, seedB);
});

test("generateRandomAvatarSeed stays random on user reroll and handles boundary random values", () => {
  let calls = 0;
  const sequence = [0.123456789, 0.987654321];
  const first = generateRandomAvatarSeed(() => sequence[calls++]!);
  const second = generateRandomAvatarSeed(() => sequence[calls++]!);

  assert.equal(calls, 2);
  assert.match(first, /^[a-z0-9]{8}$/);
  assert.match(second, /^[a-z0-9]{8}$/);
  assert.notEqual(first, second);

  // Boundary/failure RNG values must still produce a valid 8-char alphanumeric seed.
  for (const edge of [0, 1, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const seed = generateRandomAvatarSeed(() => edge);
    assert.match(seed, /^[a-z0-9]{8}$/);
  }
});

test("source guard: Artifact has no Math.random and CreateAgentForm only rerolls on button click", () => {
  const root = process.cwd();
  const artifactSource = readFileSync(join(root, "components", "Artifact.tsx"), "utf8");
  const formSource = readFileSync(
    join(root, "components", "agents", "CreateAgentForm.tsx"),
    "utf8",
  );

  assert.doesNotMatch(artifactSource, /Math\.random/);
  assert.match(artifactSource, /useId\(/);

  assert.match(formSource, /useId\(/);
  assert.match(formSource, /useState\(\(\) => deriveInitialAvatarSeed\(generatedId\)\)/);
  assert.match(formSource, /onClick=\{\(\) => setAvatarSeed\(generateRandomAvatarSeed\(\)\)\}/);
  // Ensure Math.random is never invoked inside the component render body.
  assert.doesNotMatch(formSource, /useState\([^)]*Math\.random/);
});
