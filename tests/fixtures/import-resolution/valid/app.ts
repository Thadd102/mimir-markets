// Fixture for scripts/ci/check-import-resolution.mjs: every specifier below
// has a target, so the checker must report nothing.
//
// A commented-out import is not code and must not be reported:
// import { gone } from "./commented-out-missing";

import { helper } from "./lib/helper";
import { rewritten } from "./lib/rewritten.js";
import { shape } from "./lib/shape";
import type { Shape } from "./lib/shape";
import { card } from "@/components/card";
import { nested } from "@/components/nested";
import { component } from "@/components/widget.tsx";
import "./lib/side-effect";

// Bare specifiers belong to the typechecker and package manager, not here.
import path from "node:path";
import { thing } from "some-installed-package";

// A string that merely looks like an import is text, not a module reference:
// this is how fixtures and code generators describe imports in this repository.
export const documented = 'import { gone } from "./documented-but-not-imported";';

export const lazy = () => import("./lib/lazy");
export const required = require("./lib/legacy.cjs");
export const value = [helper, rewritten, shape, card, nested, component, path, thing];

export type { Shape };
