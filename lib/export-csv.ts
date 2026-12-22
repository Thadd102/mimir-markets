import { AgentTradeResult } from "@/lib/agents/performance";

/**
 * Escapes a text field for CSV, neutralizing spreadsheet formulas that could
 * execute on load (for example, fields starting with =, +, -, @, tab, or CR).
 */
function escapeCsvField(field: string): string {
  const neutralized = field.replace(/^[=+\-@\t\r]/, "'$&");
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

/**
 * Numeric CSV fields are emitted without spreadsheet-text neutralization.
 * In particular, negative P&L and stake values must remain plain numeric cells.
 */
function escapeNumericCsvField(field: string): string {
  return field;
}

/** Generates a spreadsheet-safe performance export; string fields are neutralized, numeric fields remain numeric. */
export function generatePerformanceCsv(results: AgentTradeResult[]): string {
  const headers = [
    "Market ID",
    "Question",
    "Category",
    "State",
    "Role",
    "Outcome",
    "Stake (Atomic)",
    "P&L (Atomic)",
    "Settled At (ISO)",
  ];

  const rows = results.map((r) =>
    [
      escapeNumericCsvField(r.claimId.toString()),
      escapeCsvField(r.question),
      escapeCsvField(r.category),
      escapeCsvField(r.state),
      escapeCsvField(r.role),
      escapeCsvField(r.outcome),
      escapeNumericCsvField(r.stakeAtomic.toString()),
      escapeNumericCsvField(r.pnlAtomic.toString()),
      escapeCsvField(r.settledAt ? new Date(r.settledAt).toISOString() : ""),
    ].join(",")
  );

  return [headers.join(","), ...rows].join("\n");
}
