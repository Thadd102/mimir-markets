#!/usr/bin/env node
/** Verify worker process.env reads are documented in .env.example. */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

function isProcessEnv(node) {
  return ts.isPropertyAccessExpression(node)
    && ts.isIdentifier(node.expression)
    && node.expression.text === "process"
    && node.name.text === "env";
}

function isWrite(node) {
  const parent = node.parent;
  return (ts.isBinaryExpression(parent) && parent.left === node
      && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
      && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment)
    || ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
      && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(parent.operator))
    || ts.isDeleteExpression(parent);
}

/** Collect statically named reads from process.env in a TS/JS source string. */
export function collectEnvReads(source, fileName = "source.ts") {
  const ast = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const keys = new Set();
  function visit(node) {
    if (ts.isPropertyAccessExpression(node) && isProcessEnv(node.expression) && !isWrite(node)) {
      keys.add(node.name.text);
    } else if (ts.isElementAccessExpression(node) && isProcessEnv(node.expression)
      && !isWrite(node) && node.argumentExpression
      && ts.isStringLiteralLike(node.argumentExpression)) {
      keys.add(node.argumentExpression.text);
    } else if (ts.isVariableDeclaration(node) && node.initializer
      && isProcessEnv(node.initializer) && ts.isObjectBindingPattern(node.name)) {
      for (const element of node.name.elements) {
        if (ts.isIdentifier(element.name) || ts.isStringLiteralLike(element.name)) {
          keys.add(element.name.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return keys;
}

function listSources(directory) {
  const found = [];
  for (const name of readdirSync(directory)) {
    const file = path.join(directory, name);
    const stat = statSync(file);
    if (stat.isDirectory()) found.push(...listSources(file));
    else if (EXTENSIONS.has(path.extname(name))) found.push(file);
  }
  return found;
}

/** Commented KEY=value lines are intentionally accepted as example docs. */
export function parseDocumentedEnvKeys(content) {
  const keys = new Set();
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*#?\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (match) keys.add(match[1]);
  }
  return keys;
}

export function findUndocumentedEnvKeys(root, envExamplePath = path.join(root, ".env.example")) {
  const reads = new Map();
  for (const directory of ["agents", "lib"]) {
    const absolute = path.join(root, directory);
    let sources;
    try { sources = listSources(absolute); }
    catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
    for (const file of sources) {
      const relative = path.relative(root, file).split(path.sep).join("/");
      for (const key of collectEnvReads(readFileSync(file, "utf8"), file)) {
        if (!reads.has(key)) reads.set(key, []);
        reads.get(key).push(relative);
      }
    }
  }
  const documented = parseDocumentedEnvKeys(readFileSync(envExamplePath, "utf8"));
  return [...reads.keys()].filter((key) => !documented.has(key)).sort()
    .map((key) => ({ key, files: [...new Set(reads.get(key))].sort() }));
}

export function main(root = process.cwd()) {
  const missing = findUndocumentedEnvKeys(root);
  if (!missing.length) {
    console.log("[worker-env-docs] all worker process.env reads are documented in .env.example");
    return 0;
  }
  console.error("[worker-env-docs] undocumented worker environment variables:");
  for (const item of missing) console.error(`  ${item.key} (${item.files.join(", ")})`);
  console.error(`[worker-env-docs] ${missing.length} undocumented variable(s)`);
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  process.exitCode = main();
}
