import { execFileSync } from "node:child_process";

const ROOT_SCRATCH_PATTERNS = [
  /^(?:scratch|search|tmp|temp|debug)(?:[._-].*)?$/i,
  /^branch[-_]structure\..+$/i,
  /\.(?:py|tmp|bak|orig|swp|log)$/i,
];

function isRootScratchFile(file) {
  if (file.includes("/")) return false;
  return ROOT_SCRATCH_PATTERNS.some((pattern) => pattern.test(file));
}

const tracked = execFileSync("git", ["ls-files", "--cached", "-z"], { encoding: "utf8" });
const files = tracked.split("\0").filter(Boolean);
const spellings = new Map();
const rootScratchFiles = [];

for (const file of files) {
  if (isRootScratchFile(file)) {
    rootScratchFiles.push(file);
  }
  // Include directories: Docs/a and docs/b would merge on a case-insensitive checkout.
  let path = "";
  for (const component of file.split("/")) {
    path = path ? path + "/" + component : component;
    const key = path.toLowerCase();
    if (!spellings.has(key)) spellings.set(key, new Set());
    spellings.get(key).add(path);
  }
}

for (const key of [...spellings.keys()].sort()) {
  const paths = [...spellings.get(key)].sort();
  if (paths.length > 1) {
    console.error("Case-only tracked path collision:", paths.map((path) => JSON.stringify(path)).join(" / "));
    process.exitCode = 1;
  }
}

for (const file of rootScratchFiles.sort()) {
  console.error("Disallowed root-level scratch file:", JSON.stringify(file));
  process.exitCode = 1;
}
