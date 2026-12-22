// Fixture for scripts/ci/check-import-resolution.mjs: three specifiers below
// have no target and one does, so the checker must report exactly the three.
import { present } from "./lib/present";
import { renamed } from "./renamed-away";
import { gone } from "@/lib/gone";
import { empty } from "./empty-dir";

// Also missing, but commented out: never reported.
// import { hidden } from "./also-missing";

export const all = [present, renamed, gone, empty];
