/**
 * Environment doctor (CLI).
 *
 * Diagnoses a local `.env.local` before running workers or the web app.
 *
 * Usage:
 *   npx tsx scripts/doctor.ts [--env=.env.local]
 *
 * All checks live in `lib/env-doctor.ts` so they can be unit-tested; this file
 * only reads the env file and renders the report. No secret value is ever
 * printed — only variable names, statuses and shape explanations.
 */

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  formatDoctorReport,
  hasFailures,
  parseDotenv,
  runEnvDoctor,
} from "../lib/env-doctor";

function main(argv: string[]): void {
  const explicit = argv.find((a) => a.startsWith("--env="));
  const envPath = explicit
    ? resolve(process.cwd(), explicit.slice("--env=".length))
    : resolve(process.cwd(), ".env.local");

  if (!existsSync(envPath)) {
    console.error(`[doctor] env file not found: ${envPath}`);
    console.error("[doctor] copy .env.example to .env.local and fill in the required values.");
    process.exitCode = 1;
    return;
  }

  const env = parseDotenv(readFileSync(envPath, "utf8"));
  const report = runEnvDoctor(env);

  console.log(`[doctor] checking ${envPath}\n`);
  console.log(formatDoctorReport(report));

  if (hasFailures(report)) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2));
}
