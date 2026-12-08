/**
 * @file Read-Only Location & Country Audit CLI
 * @summary Runs the aggregate location/country audit query, prints Markdown tables to stdout, and appends them to GITHUB_STEP_SUMMARY
 * @tags Location, Country, Audit, CLI, ReadOnly
 */

import fs from 'fs';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { fetchPlaceDiff, formatPlaceDiff } from './PlaceDiff';
import {
  fetchLocationGroups,
  formatLocationAudit,
  summarizeLocationGroups,
} from './LocationAudit';

/**
 * @summary Redacts Postgres connection URLs before logging CLI error messages
 */
export function sanitizeAuditError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[REDACTED_DB_URL]');
}

/**
 * @summary Parses `--diff` and `--max-rows=N` (FP3); rejects unknown flags
 * @tags audit, cli, FP3
 */
export function parseLocationAuditArgs(argv: string[]): { diff: boolean; maxRows: number | null } {
  let diff = false;
  let maxRows: number | null = null;
  for (const arg of argv) {
    if (arg === '--diff') {
      diff = true;
    } else if (arg.startsWith('--max-rows=')) {
      const raw = arg.slice('--max-rows='.length);
      if (!/^\d+$/.test(raw) || Number(raw) < 1) {
        throw new Error(`--max-rows must be a positive integer, got "${raw}"`);
      }
      maxRows = Number(raw);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { diff, maxRows };
}

/**
 * @summary Runs the read-only location audit against Prisma, printing Markdown and appending GITHUB_STEP_SUMMARY when configured;
 * `--diff` prints the stored vs recomputed place diff instead (FP3)
 * @tags audit, cli, read-only
 */
export async function runLocationAuditCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  dotenv.config({ quiet: true });
  const args = parseLocationAuditArgs(argv);
  const prisma = new PrismaClient();

  try {
    if (args.diff) {
      const diff = await fetchPlaceDiff(prisma, { maxRows: args.maxRows });
      process.stdout.write(`${formatPlaceDiff(diff)}\n`);
      return;
    }
    const rows = await fetchLocationGroups(prisma);
    const report = summarizeLocationGroups(rows);
    const markdown = formatLocationAudit(report);

    process.stdout.write(`${markdown}\n`);

    const stepSummaryPath = process.env.GITHUB_STEP_SUMMARY;
    if (stepSummaryPath) {
      fs.appendFileSync(stepSummaryPath, `${markdown}\n`, 'utf8');
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  runLocationAuditCli()
    .then(() => {
      process.exit(0);
    })
    .catch((err: unknown) => {
      process.stderr.write(`[audit:location] Fatal error: ${sanitizeAuditError(err)}\n`);
      process.exit(1);
    });
}
