/**
 * @file Read-Only Location & Country Audit CLI
 * @summary Runs the aggregate location/country audit query, prints Markdown tables to stdout, and appends them to GITHUB_STEP_SUMMARY
 * @tags Location, Country, Audit, CLI, ReadOnly
 */

import fs from 'fs';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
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
 * @summary Runs the read-only location audit against Prisma, printing Markdown and appending GITHUB_STEP_SUMMARY when configured
 */
export async function runLocationAuditCli(): Promise<void> {
  dotenv.config({ quiet: true });
  const prisma = new PrismaClient();

  try {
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
