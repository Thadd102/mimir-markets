#!/usr/bin/env node
/**
 * Guardrail for Soroban contract crates under `contracts-soroban/`:
 *
 *  1. Detects `src/test_*.rs` files that are not declared with `mod test_*;`
 *     in their crate's `src/lib.rs` (preventing silently skipped test files).
 *  2. Detects `module::fn(` calls targeting a local crate module whose source
 *     file does not define `fn` (catching stale or broken module references
 *     before Rust compilation).
 *  3. Fails on allowlist entries that no longer match anything, so an
 *     exception cannot outlive the code it was written for.
 *
 * Intentional exceptions can be allowlisted in
 * `scripts/ci/contract-modules-allowlist.json` (or via `--allowlist <path>`).
 * See `docs/CONTRACT_TOOLCHAINS.md` for details.
 *
 * Usage:
 *   node scripts/ci/check-contract-modules.mjs [--root <dir>] [--allowlist <file>] [--json]
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DEFAULT_CONTRACTS_ROOT = path.join(REPO_ROOT, "contracts-soroban");
export const DEFAULT_ALLOWLIST_PATH = path.join(
  REPO_ROOT,
  "scripts",
  "ci",
  "contract-modules-allowlist.json",
);

/**
 * Strip Rust line comments, block comments (including nested), and string
 * literals while preserving newlines so line numbers remain accurate.
 */
export function stripRustCommentsAndStrings(source) {
  let out = "";
  let i = 0;
  const n = source.length;

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    // Line comment
    if (ch === "/" && next === "/") {
      out += "  ";
      i += 2;
      while (i < n && source[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }

    // Nested block comment
    if (ch === "/" && next === "*") {
      let depth = 1;
      out += "  ";
      i += 2;
      while (i < n && depth > 0) {
        if (source[i] === "/" && source[i + 1] === "*") {
          depth += 1;
          out += "  ";
          i += 2;
        } else if (source[i] === "*" && source[i + 1] === "/") {
          depth -= 1;
          out += "  ";
          i += 2;
        } else {
          out += source[i] === "\n" ? "\n" : " ";
          i += 1;
        }
      }
      continue;
    }

    // Raw string literal: r"...", r#"..."#, br"...", br#"..."#
    if (
      (ch === "r" || (ch === "b" && next === "r")) &&
      (i === 0 || !/[A-Za-z0-9_]/.test(source[i - 1]))
    ) {
      let j = ch === "b" ? i + 2 : i + 1;
      let hashes = 0;
      while (j < n && source[j] === "#") {
        hashes += 1;
        j += 1;
      }
      if (j < n && source[j] === '"') {
        const prefixLen = j - i + 1;
        out += " ".repeat(prefixLen);
        i = j + 1;
        const closing = '"' + "#".repeat(hashes);
        while (i < n) {
          if (source.startsWith(closing, i)) {
            out += " ".repeat(closing.length);
            i += closing.length;
            break;
          }
          out += source[i] === "\n" ? "\n" : " ";
          i += 1;
        }
        continue;
      }
    }

    // Normal string literal (and byte string b"...")
    if (ch === '"' || (ch === "b" && next === '"' && (i === 0 || !/[A-Za-z0-9_]/.test(source[i - 1])))) {
      if (ch === "b") {
        out += "  ";
        i += 2;
      } else {
        out += " ";
        i += 1;
      }
      while (i < n) {
        if (source[i] === "\\" && i + 1 < n) {
          out += source[i + 1] === "\n" ? " \n" : "  ";
          i += 2;
          continue;
        }
        if (source[i] === '"') {
          out += " ";
          i += 1;
          break;
        }
        out += source[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Extract declared module names from a `lib.rs` file.
 */
export function extractDeclaredModules(libSource) {
  const cleaned = stripRustCommentsAndStrings(libSource);
  const declared = new Set();
  const modRe = /\b(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*[;{]/g;
  let match;
  while ((match = modRe.exec(cleaned)) !== null) {
    declared.add(match[1]);
  }
  return declared;
}

/**
 * Marker added to a module's function set when it has a glob re-export
 * (`pub use x::*;`): its exported names cannot be resolved statically, so calls
 * into it are not reported.
 */
export const GLOB_REEXPORT = "*";

/**
 * Extract function names defined (or publicly re-exported) in a Rust module file.
 */
export function extractDefinedFunctions(moduleSource) {
  const cleaned = stripRustCommentsAndStrings(moduleSource);
  const fns = new Set();

  // `fn name(` or `fn name<...>`
  const fnRe =
    /\b(?:pub(?:\s*\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<|\()/g;
  let match;
  while ((match = fnRe.exec(cleaned)) !== null) {
    fns.add(match[1]);
  }

  // `pub use foo::bar;` or `pub use foo::{bar, baz as qux};`
  const pubUseRe = /\bpub(?:\s*\([^)]*\))?\s+use\s+([^;]+);/g;
  while ((match = pubUseRe.exec(cleaned)) !== null) {
    const clause = match[1].trim();
    const braceMatch = clause.match(/\{([^}]+)\}/);
    if (braceMatch) {
      for (const part of braceMatch[1].split(",")) {
        const trimmed = part.trim();
        if (trimmed === "*") fns.add(GLOB_REEXPORT);
        if (!trimmed || trimmed === "*") continue;
        const aliasMatch = trimmed.match(/\bas\s+([A-Za-z_][A-Za-z0-9_]*)$/);
        if (aliasMatch) {
          fns.add(aliasMatch[1]);
        } else {
          const leaf = trimmed.split("::").pop()?.trim();
          if (leaf && /^[A-Za-z_][A-Za-z0-9_]*$/.test(leaf)) {
            fns.add(leaf);
          }
        }
      }
    } else if (/::\s*\*$/.test(clause)) {
      // `pub use other::*;` re-exports names this scan cannot enumerate.
      fns.add(GLOB_REEXPORT);
    } else {
      const aliasMatch = clause.match(/\bas\s+([A-Za-z_][A-Za-z0-9_]*)$/);
      if (aliasMatch) {
        fns.add(aliasMatch[1]);
      } else {
        const leaf = clause.split("::").pop()?.trim();
        if (leaf && /^[A-Za-z_][A-Za-z0-9_]*$/.test(leaf)) {
          fns.add(leaf);
        }
      }
    }
  }

  return fns;
}

/**
 * Extract `module::fn(` calls from a Rust source file.
 * Returns an array of `{ module, fnName, line }`.
 */
export function extractModuleFunctionCalls(source) {
  const cleaned = stripRustCommentsAndStrings(source);
  const calls = [];
  const lines = cleaned.split("\n");
  const callRe =
    /(?<![A-Za-z0-9_:]|\.)(?:(?:crate|super|self)::)?([a-z_][a-z0-9_]*)::([a-z_][a-z0-9_]*)(?:::<[^>]*>)?\s*\(/g;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineText = lines[idx];
    let match;
    callRe.lastIndex = 0;
    while ((match = callRe.exec(lineText)) !== null) {
      const moduleName = match[1];
      const fnName = match[2];
      // Skip Rust keywords that can precede `::`
      if (moduleName === "crate" || moduleName === "super" || moduleName === "self") {
        continue;
      }
      calls.push({
        module: moduleName,
        fnName,
        line: idx + 1,
      });
    }
  }

  return calls;
}

/**
 * Load and validate the allowlist JSON file.
 */
export function loadAllowlist(allowlistPath) {
  if (!allowlistPath || !existsSync(allowlistPath)) {
    return {
      undeclaredTestModules: [],
      missingModuleFunctions: [],
    };
  }
  const raw = readFileSync(allowlistPath, "utf8");
  const parsed = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Allowlist must be a JSON object: ${allowlistPath}`);
  }
  const undeclaredTestModules = Array.isArray(parsed.undeclaredTestModules)
    ? parsed.undeclaredTestModules
    : [];
  const missingModuleFunctions = Array.isArray(parsed.missingModuleFunctions)
    ? parsed.missingModuleFunctions
    : [];

  for (const entry of undeclaredTestModules) {
    if (!entry?.crate || !entry?.module || !entry?.reason?.trim()) {
      throw new Error(
        `Invalid undeclaredTestModules allowlist entry in ${allowlistPath}: requires crate, module, and non-empty reason`,
      );
    }
  }
  for (const entry of missingModuleFunctions) {
    if (!entry?.crate || !entry?.module || !entry?.function || !entry?.reason?.trim()) {
      throw new Error(
        `Invalid missingModuleFunctions allowlist entry in ${allowlistPath}: requires crate, module, function, and non-empty reason`,
      );
    }
  }

  return { undeclaredTestModules, missingModuleFunctions };
}

function normalizeRelPath(filePath, baseDir) {
  return path.relative(baseDir, filePath).split(path.sep).join("/");
}

/**
 * Discover Soroban contract crates under `contractsRoot`.
 */
export function discoverContractCrates(contractsRoot) {
  if (!existsSync(contractsRoot)) {
    return [];
  }
  if (existsSync(path.join(contractsRoot, "src", "lib.rs"))) {
    return [
      {
        name: path.basename(contractsRoot),
        dir: contractsRoot,
        srcDir: path.join(contractsRoot, "src"),
        libPath: path.join(contractsRoot, "src", "lib.rs"),
      },
    ];
  }

  const crates = [];
  for (const entry of readdirSync(contractsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const crateDir = path.join(contractsRoot, entry.name);
    const libPath = path.join(crateDir, "src", "lib.rs");
    if (existsSync(libPath)) {
      crates.push({
        name: entry.name,
        dir: crateDir,
        srcDir: path.join(crateDir, "src"),
        libPath,
      });
    }
  }

  return crates.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * @typedef {{ crate: string, module: string, reason: string }} UndeclaredTestModuleEntry
 * @typedef {{ crate: string, module: string, function: string, reason: string, file?: string }} MissingModuleFunctionEntry
 * @typedef {{ undeclaredTestModules: UndeclaredTestModuleEntry[], missingModuleFunctions: MissingModuleFunctionEntry[] }} ContractModulesAllowlist
 */

/**
 * Run both checks across all discovered crates under `contractsRoot`.
 *
 * @param {{
 *   contractsRoot?: string,
 *   allowlistPath?: string,
 *   allowlist?: ContractModulesAllowlist | null,
 *   repoRoot?: string,
 * }} [options]
 */
export function checkContractModules({
  contractsRoot = DEFAULT_CONTRACTS_ROOT,
  allowlistPath = DEFAULT_ALLOWLIST_PATH,
  allowlist = null,
  repoRoot = REPO_ROOT,
} = {}) {
  const effectiveAllowlist = allowlist ?? loadAllowlist(allowlistPath);
  const crates = discoverContractCrates(contractsRoot);
  const findings = [];
  let checkedFiles = 0;
  let checkedCalls = 0;
  const usedAllowlistEntries = new Set();

  for (const crate of crates) {
    const libSource = readFileSync(crate.libPath, "utf8");
    const declaredModules = extractDeclaredModules(libSource);

    const srcEntries = readdirSync(crate.srcDir, { withFileTypes: true });
    const rsFiles = srcEntries
      .filter((e) => e.isFile() && e.name.endsWith(".rs"))
      .map((e) => e.name)
      .sort();

    // 1. Check for undeclared test_*.rs files
    for (const fileName of rsFiles) {
      if (!fileName.startsWith("test_")) continue;
      const modName = fileName.slice(0, -3);
      if (declaredModules.has(modName)) continue;

      const allowEntry = effectiveAllowlist.undeclaredTestModules.find(
        (entry) => entry.crate === crate.name && entry.module === modName,
      );
      if (allowEntry) {
        usedAllowlistEntries.add(allowEntry);
        continue;
      }

      const absPath = path.join(crate.srcDir, fileName);
      findings.push({
        code: "UNDECLARED_TEST_MODULE",
        crate: crate.name,
        file: normalizeRelPath(absPath, repoRoot),
        module: modName,
        message: `Test module "${modName}" (${fileName}) is not declared in ${crate.name}/src/lib.rs`,
      });
    }

    // 2. Index defined functions for each local module declared in lib.rs
    const moduleFunctions = new Map();
    for (const modName of declaredModules) {
      const flatPath = path.join(crate.srcDir, `${modName}.rs`);
      const nestedPath = path.join(crate.srcDir, modName, "mod.rs");
      const modPath = existsSync(flatPath)
        ? flatPath
        : existsSync(nestedPath)
          ? nestedPath
          : null;
      if (!modPath) continue;
      const modSource = readFileSync(modPath, "utf8");
      moduleFunctions.set(modName, extractDefinedFunctions(modSource));
    }

    // 3. Scan all .rs files in src/ for module::fn( calls targeting local modules
    for (const fileName of rsFiles) {
      const absPath = path.join(crate.srcDir, fileName);
      const relPath = normalizeRelPath(absPath, repoRoot);
      const source = readFileSync(absPath, "utf8");
      checkedFiles += 1;

      const calls = extractModuleFunctionCalls(source);
      for (const call of calls) {
        if (!moduleFunctions.has(call.module)) continue;
        checkedCalls += 1;

        const definedFns = moduleFunctions.get(call.module);
        if (definedFns.has(call.fnName) || definedFns.has(GLOB_REEXPORT)) continue;

        const allowEntry = effectiveAllowlist.missingModuleFunctions.find(
          (entry) =>
            entry.crate === crate.name &&
            entry.module === call.module &&
            entry.function === call.fnName &&
            (!entry.file || entry.file === relPath),
        );
        if (allowEntry) {
          usedAllowlistEntries.add(allowEntry);
          continue;
        }

        findings.push({
          code: "MISSING_MODULE_FUNCTION",
          crate: crate.name,
          file: relPath,
          line: call.line,
          module: call.module,
          function: call.fnName,
          message: `${relPath}:${call.line} calls ${call.module}::${call.fnName}(...) but module "${call.module}" does not define fn ${call.fnName}`,
        });
      }
    }
  }

  // An allowlist entry that no longer matches anything would silently exempt a
  // future regression with the same name, so stale entries fail the check too.
  for (const [kind, entries] of [
    ["undeclaredTestModules", effectiveAllowlist.undeclaredTestModules],
    ["missingModuleFunctions", effectiveAllowlist.missingModuleFunctions],
  ]) {
    for (const entry of entries) {
      if (usedAllowlistEntries.has(entry)) continue;
      const target =
        kind === "undeclaredTestModules"
          ? `${entry.crate}/${entry.module}`
          : `${entry.crate}: ${entry.module}::${entry.function}${entry.file ? ` in ${entry.file}` : ""}`;
      findings.push({
        code: "STALE_ALLOWLIST_ENTRY",
        crate: entry.crate,
        allowlist: kind,
        entry,
        message: `Allowlist entry ${kind} (${target}) no longer matches anything; remove it`,
      });
    }
  }

  return {
    ok: findings.length === 0,
    crates: crates.map((c) => c.name),
    checkedFiles,
    checkedCalls,
    findings,
  };
}

function parseCliArgs(argv) {
  let contractsRoot = DEFAULT_CONTRACTS_ROOT;
  let allowlistPath = DEFAULT_ALLOWLIST_PATH;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root" && argv[i + 1]) {
      contractsRoot = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "--allowlist" && argv[i + 1]) {
      allowlistPath = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/ci/check-contract-modules.mjs [--root <dir>] [--allowlist <file>] [--json]",
      );
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(2);
    }
  }

  return { contractsRoot, allowlistPath, json };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const { contractsRoot, allowlistPath, json } = parseCliArgs(process.argv.slice(2));
  const report = checkContractModules({ contractsRoot, allowlistPath });

  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.ok) {
    console.log(
      `✓ contract modules check passed (${report.crates.length} crate(s), ${report.checkedFiles} file(s), ${report.checkedCalls} local module call(s))`,
    );
  } else {
    for (const f of report.findings) {
      console.error(`✗ [${f.code}] ${f.message}`);
    }
    console.error(
      `\ncheck-contract-modules: ${report.findings.length} issue(s) found. To allowlist an intentional exception, add an entry to scripts/ci/contract-modules-allowlist.json (see docs/CONTRACT_TOOLCHAINS.md).`,
    );
  }

  process.exit(report.ok ? 0 : 1);
}
