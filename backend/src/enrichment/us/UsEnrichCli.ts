/**
 * @file US-eligibility Enrichment CLI
 * @summary CLI entry point for npm run enrich:us with strict flag validation, report archiving, and GitHub step summary output (L4)
 * @tags enrichment, us-eligibility, cli, report, prisma, L4
 */

import * as fs from 'node:fs';
import { PrismaClient } from '@prisma/client';
import * as dotenv from 'dotenv';
import { generateRunId } from '../../lib/ErrorTracker';
import {
  estimateUsCostUsd,
  formatUsEnrichSummary,
  UsEnrichReport,
  writeUsEnrichReport,
} from './report';
import { runUsEnrichment } from './run';
import { buildUsModelStep } from './usModelStep';

export interface UsEnrichCliArgs {
  maxJobs: number | null;
  budgetMin: number;
  dryRun: boolean;
  modelMaxCalls: number;
  reprocessModel: boolean;
}

const DEFAULT_MAX_JOBS = 20000;
const DEFAULT_BUDGET_MIN = 10;
const DEFAULT_MODEL_MAX_CALLS = 300;

/**
 * @summary Parses an exact non-negative base-10 integer string or throws an explicit range/format error
 */
function parseStrictInt(raw: string, flagName: string, min: number, max?: number): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid integer for ${flagName}: "${raw}"`);
  }
  const value = Number.parseInt(raw, 10);
  if (value < min || (max !== undefined && value > max)) {
    const bound = max !== undefined ? `${min}..${max}` : `>= ${min}`;
    throw new Error(`${flagName} must be within ${bound}, got ${value}`);
  }
  return value;
}

/**
 * @summary Parses and validates CLI flags for enrich:us matching EnrichCli strict semantics
 */
export function parseUsEnrichArgs(argv: string[]): UsEnrichCliArgs {
  let maxJobs: number | null = DEFAULT_MAX_JOBS;
  let sawMaxJobs = false;
  let sawAll = false;
  let budgetMin = DEFAULT_BUDGET_MIN;
  let dryRun = false;
  let modelMaxCalls = DEFAULT_MODEL_MAX_CALLS;
  let reprocessModel = false;

  for (const arg of argv) {
    if (arg === '--all') {
      sawAll = true;
      maxJobs = null;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--reprocess-model') {
      reprocessModel = true;
    } else if (arg.startsWith('--max-jobs=')) {
      sawMaxJobs = true;
      maxJobs = parseStrictInt(arg.slice('--max-jobs='.length), '--max-jobs', 1);
    } else if (arg.startsWith('--budget-min=')) {
      budgetMin = parseStrictInt(arg.slice('--budget-min='.length), '--budget-min', 1, 130);
    } else if (arg.startsWith('--model-max-calls=')) {
      modelMaxCalls = parseStrictInt(
        arg.slice('--model-max-calls='.length),
        '--model-max-calls',
        0,
        100000
      );
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (sawAll && sawMaxJobs) {
    throw new Error('--all cannot be combined with --max-jobs');
  }

  return { maxJobs, budgetMin, dryRun, modelMaxCalls, reprocessModel };
}

/**
 * @summary Redacts PostgreSQL credentials before writing CLI errors to stderr
 */
function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '<redacted-db-url>');
}

/**
 * @summary Executes the US-eligibility enrichment CLI pass, writes JSON reports, prints summary, and appends GitHub step summary
 */
export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  dotenv.config({ quiet: true });
  const args = parseUsEnrichArgs(argv);
  const startTime = Date.now();
  const startedAt = new Date(startTime).toISOString();
  const runId = generateRunId('enrich', startTime).replace(/^enrich/, 'enrich-us');
  const prisma = new PrismaClient();

  try {
    const modelStep = buildUsModelStep(process.env, {
      maxCalls: args.modelMaxCalls,
      deadlineAt: startTime + args.budgetMin * 60_000 - 30_000,
    });
    const result = await runUsEnrichment(prisma, { ...args, runId }, { modelStep });
    const finishedAt = new Date().toISOString();

    const report: UsEnrichReport = {
      schemaVersion: 'enrich-us-1',
      run: {
        runId,
        startedAt,
        finishedAt,
        dryRun: args.dryRun,
        modelEnabled: modelStep !== null,
        flags: {
          maxJobs: args.maxJobs,
          budgetMin: args.budgetMin,
          modelMaxCalls: args.modelMaxCalls,
          reprocessModel: args.reprocessModel,
        },
      },
      counts: {
        picked: result.picked,
        rulesUs: result.rulesUs,
        modelCalls: result.modelCalls,
        verdicts: result.verdicts,
        downgraded: result.downgraded,
        modelErrors: result.modelErrors,
        modelTokensIn: result.modelTokensIn,
        modelTokensOut: result.modelTokensOut,
        estimatedCostUsd: estimateUsCostUsd(result.modelTokensIn, result.modelTokensOut),
        written: result.written,
        remaining: result.remaining,
        durationMs: result.durationMs,
        stoppedBy: result.stoppedBy,
        modelStoppedBy: result.modelStoppedBy,
      },
      downgradeReasons: result.downgradeReasons,
      downgradeSamples: result.downgradeSamples,
      usDowngradeSamples: result.usDowngradeSamples,
      sample: result.sample,
    };

    writeUsEnrichReport(report);
    const summary = formatUsEnrichSummary(report);
    console.log(summary);

    const stepSummaryPath = process.env.GITHUB_STEP_SUMMARY;
    if (stepSummaryPath) {
      try {
        fs.appendFileSync(stepSummaryPath, `${summary}\n`, 'utf8');
      } catch {
        // Ignore step summary write errors
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main()
    .then(() => {
      process.exit(0);
    })
    .catch((err: unknown) => {
      console.error(`❌ ${sanitizeErrorMessage(err)}`);
      process.exit(1);
    });
}
