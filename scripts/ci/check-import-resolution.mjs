#!/usr/bin/env node
/**
 * Fails fast on unresolved relative (`./`, `../`) and alias (`@/`) imports.
 *
 * `tsc --noEmit` already reports a missing module, but it does so only after the
 * whole type graph has been built: a single renamed file arrives as one TS2307
 * among hundreds of unrelated diagnostics, and on a cold CI runner it costs a
 * full typecheck to find out. This script answers the same question with a
 * single file walk and no compiler, no dependency and no network, so a broken
 * specifier is the first thing CI says instead of the last.
 *
 * It is deliberately narrower than the typechecker: it only resolves specifiers
 * that this repository owns (relative paths and the `paths` aliases from
 * `tsconfig.json`) and only for the files `tsconfig.json` itself includes. Bare
 * package specifiers (`next`, `node:fs`, `@stellar/stellar-sdk`) are left to
 * the typechecker, because "is this package installed" is a different question
 * from "does this file exist in the repo".
 *
 * Resolution follows the TypeScript rules that matter in practice:
 *   - extensionless specifiers try `.ts`, `.tsx`, `.mts`, `.cts`, `.d.ts`
 *     (plus `.json` when `resolveJsonModule` is on);
 *   - ESM-style `.js`/`.jsx`/`.mjs`/`.cjs` specifiers that TypeScript rewrites
 *     onto their source file resolve to `.ts`/`.tsx`/`.mts`/`.cts`;
 *   - a directory resolves through `index.*`;
 *   - alias targets are relative to `baseUrl` (default: the tsconfig directory).
 *
 * Imports that were already unresolved when this gate landed are recorded in
 * `scripts/ci/import-resolution-baseline.json` (see `docs/CI_IMPORT_RESOLUTION.md`):
 * the gate fails on anything the baseline does not account for, so the checks
 * can go green today without pretending the debt does not exist.
 *
 * Run: npm run check:imports [-- --json | --strict | --update-baseline]
 */

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ── Defaults ─────────────────────────────────────────────────────────────────

/** Directories that never contain repository source worth resolving. */
const ALWAYS_SKIP = new Set([
  ".git",
  ".cache",
  ".next",
  ".turbo",
  "coverage",
  "node_modules",
  "out",
  "dist",
  "playwright-report",
  "test-results",
]);

/** Extensions a specifier may resolve to, in TypeScript's precedence order. */
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".d.ts"];

/** ESM specifier extensions that TypeScript maps back onto a source file. */
const REWRITTEN_EXTENSIONS = new Set([".js", ".jsx", ".mjs", ".cjs"]);

const MAX_REPORTED = 200;

// ── tsconfig ─────────────────────────────────────────────────────────────────

/**
 * Parse JSON that may carry TypeScript's JSONC affordances (comments and
 * trailing commas). `JSON.parse` would reject the tsconfig files real repos
 * ship, and pulling in a parser would defeat the point of this script.
 */
export function parseJsonc(text) {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    if (char === '"') {
      // Copy string literals verbatim so their contents are never mistaken for
      // comments.
      let cursor = index + 1;
      while (cursor < text.length) {
        if (text[cursor] === "\\") cursor += 2;
        else if (text[cursor] === '"') break;
        else cursor += 1;
      }
      out += text.slice(index, cursor + 1);
      index = cursor + 1;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = text.indexOf("*/", index + 2);
      index = end < 0 ? text.length : end + 2;
      continue;
    }
    out += char;
    index += 1;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

/**
 * Compile a tsconfig `include`/`exclude` pattern into a RegExp over a POSIX
 * path relative to the project root. Supports `**`, `*` and `?`; everything
 * else is literal. Patterns without a wildcard also match anything beneath a
 * matching directory, which is how TypeScript reads a bare directory entry.
 */
export function globToRegExp(pattern) {
  const normalized = pattern.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  let regex = "";
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index];
    if (char === "*") {
      if (normalized[index + 1] === "*") {
        // `**/` spans zero or more directories; a trailing `**` spans anything.
        if (normalized[index + 2] === "/") {
          regex += "(?:[^/]+/)*";
          index += 2;
        } else {
          regex += ".*";
          index += 1;
        }
      } else {
        regex += "[^/]*";
      }
      continue;
    }
    if (char === "?") {
      regex += "[^/]";
      continue;
    }
    regex += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${regex}(?:/.*)?$`);
}

/** Project configuration this check needs, derived from one tsconfig file. */
export function loadProjectConfig(tsconfigPath) {
  const root = path.dirname(tsconfigPath);
  const tsconfig = parseJsonc(readFileSync(tsconfigPath, "utf8"));
  const options = tsconfig.compilerOptions ?? {};

  const include = Array.isArray(tsconfig.include) && tsconfig.include.length > 0
    ? tsconfig.include
    : ["**/*.ts", "**/*.tsx"];
  const exclude = Array.isArray(tsconfig.exclude) ? tsconfig.exclude : [];

  const baseUrl = path.resolve(root, options.baseUrl ?? ".");
  const aliasEntries = [];
  for (const [pattern, targets] of Object.entries(options.paths ?? {})) {
    if (!pattern.endsWith("*") || !pattern.includes("*")) continue;
    const prefix = pattern.slice(0, pattern.indexOf("*"));
    const suffixes = (Array.isArray(targets) ? targets : [targets])
      .filter((target) => typeof target === "string")
      // `"@/*": ["./*"]` means "append the rest after the prefix"; the
      // trailing `*` is the wildcard slot, not part of the directory.
      .map((target) => target.replace(/^\.\//, "").replace(/\*$/, ""));
    aliasEntries.push({ prefix, suffixes });
  }
  // Longest prefix wins, so `@/lib/*` beats `@/*`.
  aliasEntries.sort((a, b) => b.prefix.length - a.prefix.length);

  return {
    root,
    baseUrl,
    include: include.map(globToRegExp),
    exclude: exclude.map(globToRegExp),
    extensions: options.resolveJsonModule === true
      ? [...SOURCE_EXTENSIONS, ".json"]
      : [...SOURCE_EXTENSIONS],
    aliasEntries,
    includeJs: include.some((pattern) => /\.(jsx?|mjs|cjs)$/.test(pattern)),
  };
}

// ── File discovery ───────────────────────────────────────────────────────────

function realPathType(candidate) {
  try {
    const stat = statSync(candidate);
    return stat.isFile() ? "file" : stat.isDirectory() ? "dir" : "other";
  } catch {
    return "missing";
  }
}

/**
 * Every file the tsconfig includes, as absolute paths. Directory walks are
 * pruned by the exclude patterns so `deploy/` and friends are never read.
 */
export function listSourceFiles(config) {
  const files = [];
  const allowedExtensions = new Set(
    config.includeJs
      ? [...config.extensions, ".js", ".jsx", ".mjs", ".cjs"]
      : config.extensions,
  );
  const isExcluded = (relative) =>
    config.exclude.some((pattern) => pattern.test(relative));

  function walk(directory) {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (ALWAYS_SKIP.has(entry.name)) continue;
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(config.root, absolute).split(path.sep).join("/");
      if (isExcluded(relative)) continue;
      if (entry.isDirectory()) {
        walk(absolute);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!allowedExtensions.has(path.extname(entry.name))) continue;
      if (!config.include.some((pattern) => pattern.test(relative))) continue;
      files.push(absolute);
    }
  }

  walk(config.root);
  return files.sort();
}

// ── Import extraction ────────────────────────────────────────────────────────

/**
 * A small lexer for the JavaScript/TypeScript grammar this check needs: enough
 * to tell code from comments, strings and template literals.
 *
 * Regex extraction cannot do this job. The specifier of an import *is* a string
 * literal, so strings cannot simply be blanked out first; a commented-out
 * import must not be reported; and a file that merely mentions
 * `import { a } from "./a"` inside a string (a fixture, a code generator, this
 * check's own tests) must not be reported either. Tokens carry the line they
 * start on, so a failure can point at it.
 */
export function tokenize(source) {
  const tokens = [];
  const length = source.length;
  let index = 0;
  let line = 1;
  let mode = "code";
  let braces = 0;
  const templateStack = [];
  let previous = null;

  const push = (type, value, startLine) => {
    const token = { type, value, line: startLine };
    tokens.push(token);
    if (type !== "string" && type !== "regex") previous = token;
    return token;
  };

  // `/` starts a regex literal only where a value cannot already have ended,
  // otherwise `a / b` would be read as an unterminated regex and swallow the
  // rest of the file.
  const REGEX_PRECEDING_KEYWORDS = new Set([
    "return", "typeof", "instanceof", "in", "of", "new", "delete", "void",
    "throw", "case", "do", "else", "yield", "await",
  ]);
  const REGEX_PRECEDING_PUNCT = new Set([
    "(", ",", "=", ":", "[", "{", ";", "?", "+", "-", "*", "%", "!", "&",
    "|", "^", "~", "<", ">",
  ]);
  const canStartRegex = () => {
    if (!previous) return true;
    if (previous.type === "ident") return REGEX_PRECEDING_KEYWORDS.has(previous.value);
    return REGEX_PRECEDING_PUNCT.has(previous.value);
  };

  const readQuoted = (quote) => {
    const startLine = line;
    let value = "";
    index += 1;
    while (index < length) {
      const char = source[index];
      if (char === "\\") {
        value += source.slice(index, index + 2);
        index += 2;
        continue;
      }
      if (char === quote) {
        index += 1;
        return { value, line: startLine };
      }
      if (char === "\n") break; // unterminated: stop at the line end
      value += char;
      index += 1;
    }
    return { value, line: startLine };
  };

  while (index < length) {
    const char = source[index];

    if (char === "\n") {
      line += 1;
      index += 1;
      continue;
    }
    if (char === " " || char === "\t" || char === "\r" || char === "\f" || char === "\v") {
      index += 1;
      continue;
    }

    if (mode === "template") {
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (char === "`") {
        mode = templateStack.pop() ?? "code";
        index += 1;
        continue;
      }
      if (char === "$" && source[index + 1] === "{") {
        templateStack.push("template");
        mode = "code";
        braces = 0;
        index += 2;
        continue;
      }
      index += 1;
      continue;
    }

    // mode === "code"
    if (char === "/" && source[index + 1] === "/") {
      while (index < length && source[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      const end = source.indexOf("*/", index + 2);
      const stop = end < 0 ? length : end + 2;
      for (const char of source.slice(index, stop)) if (char === "\n") line += 1;
      index = stop;
      continue;
    }
    if (char === '"' || char === "'") {
      const { value, line: startLine } = readQuoted(char);
      push("string", value, startLine);
      continue;
    }
    if (char === "`") {
      templateStack.push(mode);
      mode = "template";
      index += 1;
      continue;
    }
    if (char === "/" && canStartRegex()) {
      const startLine = line;
      let cursor = index + 1;
      let inClass = false;
      while (cursor < length) {
        const inner = source[cursor];
        if (inner === "\\") {
          cursor += 2;
          continue;
        }
        if (inner === "\n") break;
        if (inner === "[") inClass = true;
        else if (inner === "]") inClass = false;
        else if (inner === "/" && !inClass) {
          cursor += 1;
          break;
        }
        cursor += 1;
      }
      push("regex", source.slice(index, cursor), startLine);
      index = cursor;
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      const startLine = line;
      let cursor = index;
      while (cursor < length && /[A-Za-z0-9_$]/.test(source[cursor])) cursor += 1;
      push("ident", source.slice(index, cursor), startLine);
      index = cursor;
      continue;
    }
    if (/[0-9]/.test(char)) {
      const startLine = line;
      let cursor = index;
      while (cursor < length && /[0-9a-zA-Z._]/.test(source[cursor])) cursor += 1;
      push("number", source.slice(index, cursor), startLine);
      index = cursor;
      continue;
    }

    if (char === "{") braces += 1;
    if (char === "}") {
      braces -= 1;
      // Closing a `${ ... }` substitution returns to the template literal.
      if (braces < 0 && templateStack.length > 0) {
        braces = 0;
        mode = templateStack.pop();
        index += 1;
        continue;
      }
    }
    push("punct", char, line);
    index += 1;
  }

  return tokens;
}

/**
 * The specifier of the import/export clause starting at `tokens[start]`, or
 * null when that statement carries none (`export const x = "y"`).
 */
function readClause(tokens, start) {
  let cursor = start + 1;
  const limit = Math.min(tokens.length, start + 200);
  while (cursor < limit) {
    const token = tokens[cursor];
    if (token.type === "punct" && (token.value === ";" || token.value === "=" || token.value === ".")) {
      return null;
    }
    if (token.type === "ident" && token.value === "from") {
      const next = tokens[cursor + 1];
      return next && next.type === "string" ? { specifier: next.value, line: next.line } : null;
    }
    // `import "side-effect"` — the specifier is the statement's first string.
    if (token.type === "string") {
      return tokens[start].value === "import" ? { specifier: token.value, line: token.line } : null;
    }
    cursor += 1;
  }
  return null;
}

/**
 * All module specifiers in a source file, with 1-based line numbers, in source
 * order. `import(...)` and `require(...)` count: they are just as able to point
 * at a file that was renamed away.
 */
export function extractSpecifiers(source) {
  const tokens = tokenize(source);
  const found = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type !== "ident") continue;

    if (token.value === "import" || token.value === "export") {
      const next = tokens[index + 1];
      if (token.value === "import" && next && next.value === "(") {
        const argument = tokens[index + 2];
        if (argument && argument.type === "string") {
          found.push({ specifier: argument.value, line: argument.line });
        }
        continue;
      }
      if (next && next.value === ".") continue; // import.meta
      const clause = readClause(tokens, index);
      if (clause) found.push(clause);
      continue;
    }

    if (token.value === "require") {
      const open = tokens[index + 1];
      const argument = tokens[index + 2];
      if (open && open.value === "(" && argument && argument.type === "string") {
        found.push({ specifier: argument.value, line: argument.line });
      }
    }
  }
  return found;
}

// ── Resolution ───────────────────────────────────────────────────────────────

/** True for specifiers this repository must own a file for. */
export function isOwnedSpecifier(specifier, config) {
  if (specifier.startsWith("./") || specifier.startsWith("../")) return true;
  if (specifier === "." || specifier === "..") return true;
  return config.aliasEntries.some(({ prefix }) => specifier.startsWith(prefix));
}

function resolveBase(specifier, fromDirectory, config) {
  if (specifier.startsWith("./") || specifier.startsWith("../") || specifier === "." || specifier === "..") {
    return path.resolve(fromDirectory, specifier);
  }
  for (const { prefix, suffixes } of config.aliasEntries) {
    if (!specifier.startsWith(prefix)) continue;
    const rest = specifier.slice(prefix.length);
    // A specifier that matches a prefix but no target is not silently dropped:
    // the caller reports it against the first target.
    return path.resolve(config.baseUrl, suffixes[0] ?? "", rest);
  }
  return null;
}

/**
 * The file a specifier points at, or null when nothing exists. `candidates`
 * records every path tried so the failure message can be actionable.
 */
export function resolveSpecifier(specifier, fromFile, config) {
  const base = resolveBase(specifier, path.dirname(fromFile), config);
  if (base === null) return { resolved: null, candidates: [], owned: false };

  const candidates = [];
  const tryFile = (candidate) => {
    candidates.push(candidate);
    return realPathType(candidate) === "file" ? candidate : null;
  };
  const tryDirectoryIndex = (directory) => {
    for (const extension of config.extensions) {
      const hit = tryFile(path.join(directory, `index${extension}`));
      if (hit) return hit;
    }
    return null;
  };

  // 1. The specifier as written ("./data.json", "./x.ts").
  const asWritten = tryFile(base);
  if (asWritten) return { resolved: asWritten, candidates, owned: true };

  // 2. ESM specifiers ("../lib/x.js") that TypeScript rewrites onto source.
  const extension = path.extname(base);
  const stem = extension && (REWRITTEN_EXTENSIONS.has(extension) || SOURCE_EXTENSIONS.includes(extension))
    ? base.slice(0, -extension.length)
    : base;

  // `.d.ts` and `.ts` are already covered by step 1: TypeScript never resolves
  // a written `./x.d.ts` to `./x.ts`, and neither does this check.
  for (const candidate of config.extensions) {
    const hit = tryFile(stem + candidate);
    if (hit) return { resolved: hit, candidates, owned: true };
  }

  // 3. A directory through its index file.
  const directoryIndex = tryDirectoryIndex(base);
  if (directoryIndex) return { resolved: directoryIndex, candidates, owned: true };

  return { resolved: null, candidates, owned: true };
}

// ── Checks ───────────────────────────────────────────────────────────────────

/**
 * Walk the project and collect every unresolved owned specifier. Pure over the
 * filesystem so tests can point it at a synthetic fixture tree.
 */
export function findUnresolvedImports({ config, files = listSourceFiles(config) }) {
  const unresolved = [];
  let checkedSpecifiers = 0;
  let checkedFiles = 0;

  for (const file of files) {
    let source;
    try {
      source = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    checkedFiles += 1;
    for (const { specifier, line } of extractSpecifiers(source)) {
      if (!isOwnedSpecifier(specifier, config)) continue;
      checkedSpecifiers += 1;
      const result = resolveSpecifier(specifier, file, config);
      if (result.resolved) continue;
      unresolved.push({
        file: path.relative(config.root, file).split(path.sep).join("/"),
        line,
        specifier,
        expected: result.candidates[0] ?? null,
      });
    }
  }

  return {
    unresolved,
    checkedFiles,
    checkedSpecifiers,
    resolvedSpecifiers: checkedSpecifiers - unresolved.length,
  };
}

// ── Baseline ─────────────────────────────────────────────────────────────────

/**
 * The repository already shipped unresolved imports before this gate existed.
 * Failing on them would make the gate unusable, so they are recorded in a
 * reviewed baseline: the gate fails on anything the baseline does not account
 * for. Entries are keyed by file and specifier (not line) so ordinary edits
 * above an import do not churn the file. The baseline shrinks; it never grows
 * without a deliberate `--update-baseline`.
 */
export const DEFAULT_BASELINE_PATH = "scripts/ci/import-resolution-baseline.json";

/**
 * The baseline belongs to the project being checked, not to the shell's working
 * directory: `--tsconfig tests/fixtures/...` must not inherit the repository's
 * debt, and a checkout invoked from elsewhere must still find its own baseline.
 */
export function defaultBaselinePath(config) {
  return path.join(config.root, DEFAULT_BASELINE_PATH);
}

export function baselineKey(entry) {
  return `${entry.file}::${entry.specifier}`;
}

export function readBaseline(baselinePath) {
  let text;
  try {
    text = readFileSync(baselinePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { entries: new Map(), exists: false };
    throw error;
  }
  const parsed = JSON.parse(text);
  const entries = new Map();
  for (const entry of parsed.unresolved ?? []) {
    if (typeof entry?.file !== "string" || typeof entry?.specifier !== "string") {
      throw new Error(`malformed baseline entry in ${baselinePath}: ${JSON.stringify(entry)}`);
    }
    entries.set(baselineKey(entry), entry);
  }
  return { entries, exists: true };
}

export function serializeBaseline(unresolved) {
  const unique = new Map();
  for (const entry of unresolved) {
    unique.set(baselineKey(entry), { file: entry.file, specifier: entry.specifier });
  }
  const entries = [...unique.values()].sort(
    (a, b) => a.file.localeCompare(b.file) || a.specifier.localeCompare(b.specifier),
  );
  return `${JSON.stringify(
    {
      // Reviewed debt: imports with no target file at the time this gate
      // landed. Everything here is a real missing module, not a resolution
      // rule this script does not implement (see docs/CI_IMPORT_RESOLUTION.md).
      note: "Known-unresolved imports. Regenerate with: npm run check:imports -- --update-baseline",
      unresolved: entries,
    },
    null,
    2,
  )}\n`;
}

/**
 * Split the observed unresolved imports into new failures and known debt.
 * `stale` lists baseline entries whose import no longer exists (fixed, or the
 * file was deleted) so the baseline can be pruned instead of silently rotting.
 */
export function classifyAgainstBaseline(unresolved, baselineEntries) {
  const newFailures = [];
  const known = [];
  const observed = new Set();
  for (const entry of unresolved) {
    const key = baselineKey(entry);
    if (baselineEntries.has(key)) {
      known.push(entry);
      observed.add(key);
    } else {
      newFailures.push(entry);
    }
  }
  const stale = [...baselineEntries.keys()].filter((key) => !observed.has(key));
  return { newFailures, known, stale };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

function usage() {
  return [
    "Usage: npm run check:imports -- [options]",
    "",
    "Resolves every relative (`./`, `../`) and alias (`@/`) import in the files",
    "`tsconfig.json` includes and fails on the ones with no target file.",
    "Specifiers recorded in the reviewed baseline are reported but do not fail.",
    "",
    "Options:",
    "  --tsconfig <path>         tsconfig to read (default: ./tsconfig.json)",
    `  --baseline <path>         known-unresolved baseline (default: <project root>/${DEFAULT_BASELINE_PATH})`,
    "  --strict                  fail on every unresolved import, baseline included",
    "  --update-baseline         rewrite the baseline from the current tree, then exit 0",
    "  --json                    print a machine-readable report",
    "  --quiet                   print only the summary",
    "  --help, -h                show this help",
  ].join("\n");
}

export function parseArgs(argv = []) {
  const options = {
    tsconfig: "tsconfig.json",
    baseline: null,
    strict: false,
    updateBaseline: false,
    json: false,
    quiet: false,
    help: false,
  };
  const takeValue = (name, index) => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("-")) throw new Error(`${name} requires a path.`);
    return value;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else if (argument === "--json") {
      options.json = true;
    } else if (argument === "--quiet") {
      options.quiet = true;
    } else if (argument === "--strict") {
      options.strict = true;
    } else if (argument === "--update-baseline") {
      options.updateBaseline = true;
    } else if (argument === "--tsconfig") {
      options.tsconfig = takeValue("--tsconfig", index);
      index += 1;
    } else if (argument.startsWith("--tsconfig=")) {
      options.tsconfig = argument.slice("--tsconfig=".length);
    } else if (argument === "--baseline") {
      options.baseline = takeValue("--baseline", index);
      index += 1;
    } else if (argument.startsWith("--baseline=")) {
      options.baseline = argument.slice("--baseline=".length);
    } else {
      throw new Error(`Unknown option: ${argument}. Use --help for supported options.`);
    }
  }
  return options;
}

export function formatReport(entries) {
  const lines = [];
  const shown = entries.slice(0, MAX_REPORTED);
  for (const entry of shown) {
    lines.push(`✗ ${entry.file}:${entry.line}  ${entry.specifier}`);
    if (entry.expected) lines.push(`    no file at ${entry.expected}`);
  }
  if (entries.length > shown.length) {
    lines.push(`… and ${entries.length - shown.length} more (see --json)`);
  }
  return lines.join("\n");
}

export function summarize(report) {
  return (
    `${report.resolvedSpecifiers}/${report.checkedSpecifiers} relative and alias imports resolve ` +
    `across ${report.checkedFiles} files`
  );
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`check-import-resolution: ${error.message}`);
    return 2;
  }
  if (options.help) {
    console.log(usage());
    return 0;
  }

  const tsconfigPath = path.resolve(options.tsconfig);

  let report;
  let baseline;
  let baselinePath;
  try {
    const config = loadProjectConfig(tsconfigPath);
    baselinePath = options.baseline === null ? defaultBaselinePath(config) : path.resolve(options.baseline);
    report = { ...findUnresolvedImports({ config }), tsconfig: path.relative(process.cwd(), tsconfigPath) || "tsconfig.json" };
    baseline = readBaseline(baselinePath);
  } catch (error) {
    console.error(`check-import-resolution: ${error.message}`);
    return 2;
  }

  if (options.updateBaseline) {
    writeFileSync(baselinePath, serializeBaseline(report.unresolved));
    const relative = path.relative(process.cwd(), baselinePath) || baselinePath;
    // Counted by file and specifier: one broken module imported twice is one
    // entry, and the baseline is a list of modules, not of occurrences.
    const distinct = new Set(report.unresolved.map(baselineKey)).size;
    console.log(`check-import-resolution: wrote ${distinct} known-unresolved imports to ${relative}`);
    return 0;
  }

  const { newFailures, known, stale } = options.strict
    ? { newFailures: report.unresolved, known: [], stale: [] }
    : classifyAgainstBaseline(report.unresolved, baseline.entries);

  if (options.json) {
    console.log(
      JSON.stringify(
        { ...report, baseline: path.relative(process.cwd(), baselinePath), newFailures, known, stale },
        null,
        2,
      ),
    );
    return newFailures.length === 0 ? 0 : 1;
  }

  if (newFailures.length > 0 && !options.quiet) {
    console.error(formatReport(newFailures));
    console.error("");
  }

  if (stale.length > 0 && !options.quiet) {
    console.error(
      `note: ${stale.length} baseline entr${stale.length === 1 ? "y is" : "ies are"} no longer unresolved ` +
        `(prune with --update-baseline): ${stale.slice(0, 5).join(", ")}${stale.length > 5 ? ", …" : ""}`,
    );
  }

  const summary = summarize(report);

  if (newFailures.length === 0) {
    const distinctKnown = new Set(known.map(baselineKey)).size;
    const suffix = distinctKnown > 0 ? ` (${distinctKnown} known-unresolved recorded in the baseline)` : "";
    console.log(`✓ ${summary}${suffix}`);
    return 0;
  }

  console.error(`✗ ${summary} — ${newFailures.length} unresolved import${newFailures.length === 1 ? "" : "s"}:`);
  if (!options.strict && !baseline.exists) {
    console.error(`  (no baseline at ${path.relative(process.cwd(), baselinePath)}; record accepted debt with --update-baseline)`);
  }
  return 1;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2));
}
