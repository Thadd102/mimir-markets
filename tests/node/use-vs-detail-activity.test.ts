import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const HOOK_PATH = path.resolve(process.cwd(), "hooks/useVsDetail.ts");

function readHookSource(): string {
  return fs.readFileSync(HOOK_PATH, "utf8");
}

function extractFetchActivityBlock(src: string): string {
  const start = src.indexOf("const fetchActivity = useCallback");
  assert.ok(start !== -1, "fetchActivity callback should exist in hooks/useVsDetail.ts");
  const end = src.indexOf("// ── Manual refresh", start);
  assert.ok(end !== -1, "Manual refresh section should follow fetchActivity");
  return src.slice(start, end);
}

describe("useVsDetail activity refresh error handling", () => {
  it("exposes activityStale on UseVsDetailResult and initializes it to false", () => {
    const src = readHookSource();
    assert.match(src, /activityStale:\s*boolean;/);
    assert.match(src, /const\s+\[activityStale,\s*setActivityStale\]\s*=\s*useState\(false\);/);
    assert.match(src, /return\s*\{[\s\S]*\bactivityStale,[\s\S]*\};/);
  });

  it("resets activityStale and hasActivityRef when vsId changes", () => {
    const src = readHookSource();
    const resetStart = src.indexOf("prevVsIdRef.current !== null && prevVsIdRef.current !== vsId");
    assert.ok(resetStart !== -1, "vsId change reset block should exist");
    const resetEnd = src.indexOf("prevVsIdRef.current = vsId;", resetStart);
    const resetBlock = src.slice(resetStart, resetEnd);

    assert.match(resetBlock, /setActivity\(\[\]\);/);
    assert.match(resetBlock, /setActivityError\(null\);/);
    assert.match(resetBlock, /setActivityStale\(false\);/);
    assert.match(resetBlock, /hasActivityRef\.current\s*=\s*false;/);
  });

  it("keeps the last good activity rows and marks them stale when a refresh fails", () => {
    const block = extractFetchActivityBlock(readHookSource());

    // Success path updates rows, clears stale flag, and tracks whether rows exist.
    assert.match(block, /setActivity\(rows\);/);
    assert.match(block, /setActivityStale\(false\);/);
    assert.match(block, /hasActivityRef\.current\s*=\s*rows\.length\s*>\s*0;/);

    // Error path surfaces the error, marks stale only when prior rows exist,
    // and never clears the last good activity rows.
    const catchStart = block.indexOf("} catch (err) {");
    const finallyStart = block.indexOf("} finally {", catchStart);
    assert.ok(catchStart !== -1 && finallyStart !== -1, "catch/finally blocks should exist");
    const catchBlock = block.slice(catchStart, finallyStart);

    assert.match(catchBlock, /setActivityError\(/);
    assert.match(catchBlock, /if\s*\(hasActivityRef\.current\)\s*\{\s*setActivityStale\(true\);\s*\}/);
    assert.doesNotMatch(catchBlock, /setActivity\(\s*\[\s*\]\s*\)/);
  });

  it("clears activity and stale state for invalid or sample markets", () => {
    const block = extractFetchActivityBlock(readHookSource());
    const guardStart = block.indexOf("if (!isValidVsId(vsId) || isSampleVS)");
    const guardEnd = block.indexOf("return;", guardStart);
    assert.ok(guardStart !== -1 && guardEnd !== -1, "invalid/sample guard should exist");
    const guardBlock = block.slice(guardStart, guardEnd);

    assert.match(guardBlock, /setActivity\(\[\]\);/);
    assert.match(guardBlock, /setActivityStale\(false\);/);
    assert.match(guardBlock, /hasActivityRef\.current\s*=\s*false;/);
  });
});
