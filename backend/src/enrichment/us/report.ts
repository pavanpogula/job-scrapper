/**
 * @file US-eligibility report writer & step-summary formatter
 * @summary Persists enrich-us-<runId>.json and latest-enrich-us.json, and renders counts, estimated cost, and the 20-row evidence sample (L4)
 * @tags enrichment, us-eligibility, report, summary, artifacts, L4
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ModelStopReason } from '../model/modelStep';
import type { UsSampleRow, UsStopReason, UsVerdictCounts } from './run';

const PRICE_IN_PER_MILLION_USD = 0.1;
const PRICE_OUT_PER_MILLION_USD = 0.4;

export interface UsEnrichReport {
  schemaVersion: 'enrich-us-1';
  run: {
    runId: string;
    startedAt: string;
    finishedAt: string;
    dryRun: boolean;
    modelEnabled: boolean;
    flags: {
      maxJobs: number | null;
      budgetMin: number;
      modelMaxCalls: number;
    };
  };
  counts: {
    picked: number;
    rulesUs: number;
    modelCalls: number;
    verdicts: UsVerdictCounts;
    downgraded: number;
    modelErrors: number;
    modelTokensIn: number;
    modelTokensOut: number;
    estimatedCostUsd: number;
    written: number;
    remaining: number;
    durationMs: number;
    stoppedBy: UsStopReason;
    modelStoppedBy: ModelStopReason | null;
  };
  sample: UsSampleRow[];
}

/**
 * @summary Calculates estimated token spend in USD at $0.10/M input and $0.40/M output tokens
 */
export function estimateUsCostUsd(tokensIn: number, tokensOut: number): number {
  return (tokensIn * PRICE_IN_PER_MILLION_USD + tokensOut * PRICE_OUT_PER_MILLION_USD) / 1_000_000;
}

/**
 * @summary Escapes pipes and line breaks for Markdown table cells
 */
function escapeCell(raw: string | null): string {
  if (!raw) {
    return '—';
  }
  return raw.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ').trim();
}

/**
 * @summary Writes monthly archive enrich-us-<runId>.json and output/latest-enrich-us.json without touching other reports
 */
export function writeUsEnrichReport(
  report: UsEnrichReport,
  baseDir?: string
): { reportPath: string; latestPath: string } {
  const outDir = baseDir ?? path.join(process.cwd(), 'output');
  const date = new Date(report.run.startedAt);
  const yyyyMm = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  const reportsDir = path.join(outDir, 'reports', yyyyMm);
  fs.mkdirSync(reportsDir, { recursive: true });

  const reportPath = path.join(reportsDir, `enrich-us-${report.run.runId}.json`);
  const latestPath = path.join(outDir, 'latest-enrich-us.json');
  const serialized = JSON.stringify(report, null, 2);

  fs.writeFileSync(reportPath, serialized, 'utf8');
  fs.writeFileSync(latestPath, serialized, 'utf8');

  return { reportPath, latestPath };
}

/**
 * @summary Formats US-eligibility run counters, estimated cost, and the 20-row evidence sample into Markdown
 */
export function formatUsEnrichSummary(report: UsEnrichReport): string {
  const c = report.counts;
  const dry = report.run.dryRun ? 'yes' : 'no';
  const modelStatus = report.run.modelEnabled ? c.modelStoppedBy ?? 'done' : 'off';

  const lines = [
    '### US eligibility enrichment',
    '| picked | rulesUs | modelCalls | us | worldwide | not_us | unclear | downgraded | modelErrors | written | remaining | stoppedBy |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
    `| ${c.picked} | ${c.rulesUs} | ${c.modelCalls} | ${c.verdicts.us} | ${c.verdicts.worldwide} | ${c.verdicts.not_us} | ${c.verdicts.unclear} | ${c.downgraded} | ${c.modelErrors} | ${c.written} | ${c.remaining} | ${c.stoppedBy} |`,
    '',
    '| Metric | Value |',
    '|---|---|',
    `| Model | ${modelStatus === 'off' ? 'model: off' : modelStatus} |`,
    `| Tokens (in / out) | ${c.modelTokensIn} / ${c.modelTokensOut} |`,
    `| Estimated cost (estimate, $0.10/M in, $0.40/M out) | $${c.estimatedCostUsd.toFixed(4)} |`,
    `| Duration (ms) | ${c.durationMs} |`,
    `| Dry run | ${dry} |`,
  ];

  if (report.sample.length > 0) {
    lines.push(
      '',
      `#### Evidence sample (${report.sample.length} rows)`,
      '| Location | Verdict | Source | Evidence |',
      '|---|---|---|---|'
    );
    for (const row of report.sample) {
      lines.push(
        `| ${escapeCell(row.locationName)} | ${row.verdict} | ${row.source} | ${escapeCell(row.evidence?.slice(0, 120) ?? null)} |`
      );
    }
  }

  return lines.join('\n');
}
