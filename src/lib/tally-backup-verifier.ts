import crypto from "node:crypto";

export interface MigrationManifest {
  companyName: string;
  groupsCount: number;
  ledgersCount: number;
  stockItemsCount: number;
  vouchersCount: number;
  totalDebit: number;
  totalCredit: number;
}

export interface MigrationParityReport {
  overallParityPct: number;
  status: "EXACT_MATCH" | "MINOR_VARIANCE" | "MISMATCH";
  checks: Array<{
    metric: string;
    sourceVal: number;
    targetVal: number;
    diff: number;
    matched: boolean;
  }>;
  snapshotChecksumSha256: string;
  generatedAt: string;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * Verifies Tally Backup/XML vs EasyAccount PostgreSQL parity across masters, vouchers, and Trial Balance Dr/Cr totals.
 */
export function verifyTallyMigrationParity(
  source: MigrationManifest,
  target: MigrationManifest
): MigrationParityReport {
  const checks = [
    { metric: "Account Groups", sourceVal: source.groupsCount, targetVal: target.groupsCount },
    { metric: "Ledgers", sourceVal: source.ledgersCount, targetVal: target.ledgersCount },
    { metric: "Stock Items", sourceVal: source.stockItemsCount, targetVal: target.stockItemsCount },
    { metric: "Vouchers", sourceVal: source.vouchersCount, targetVal: target.vouchersCount },
    { metric: "Total Debit (₹)", sourceVal: round2(source.totalDebit), targetVal: round2(target.totalDebit) },
    { metric: "Total Credit (₹)", sourceVal: round2(source.totalCredit), targetVal: round2(target.totalCredit) },
  ].map((c) => {
    const diff = round2(c.targetVal - c.sourceVal);
    return { ...c, diff, matched: Math.abs(diff) <= 0.05 };
  });

  const matchedCount = checks.filter((c) => c.matched).length;
  const overallParityPct = round2((matchedCount / checks.length) * 100);
  const status: MigrationParityReport["status"] =
    overallParityPct === 100 ? "EXACT_MATCH" : overallParityPct >= 66 ? "MINOR_VARIANCE" : "MISMATCH";

  const snapshotChecksumSha256 = crypto
    .createHash("sha256")
    .update(JSON.stringify({ source, target, checks }))
    .digest("hex");

  return {
    overallParityPct,
    status,
    checks,
    snapshotChecksumSha256,
    generatedAt: new Date().toISOString(),
  };
}
