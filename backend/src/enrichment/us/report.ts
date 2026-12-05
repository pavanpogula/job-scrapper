/**
 * @file US-eligibility report writer & step-summary formatter
 * @summary Persists enrich-us-<runId>.json and latest-enrich-us.json, and renders counts, estimated cost, and the 20-row evidence sample (L4)
 * @tags enrichment, us-eligibility, report, summary, artifacts, L4
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ModelStopReason } from '../model/modelStep';
import {
  US_SAMPLE_EVIDENCE_CHARS,
  UsDowngradeReasonCounts,
  UsDowngradeSampleRow,
  UsSampleRow,
  UsStopReason,
  UsVerdictCounts,
} from './run';
import type { UsDowngradeReason } from './usModelStep';

const PRICE_IN_PER_MILLION_USD = 0.1;
const PRICE_OUT_PER_MILLION_USD = 0.4;

const US_ENTITY = String.raw`(?:(?-i:U\.S\.(?:A\.?)?|USA|US)|United States(?: of America)?)`;
const RULE_HIGHLIGHT_PATTERNS: ReadonlyArray<RegExp> = [
  new RegExp(
    String.raw`\b(?:must|need to|required to|should)\s+(?:currently\s+)?(?:be\s+)?(?:located|based|reside|residing|live|living)\s+(?:in|within)\s+(?:the\s+)?(?:continental\s+)?${US_ENTITY}(?![\w-])`,
    'i'
  ),
  new RegExp(
    String.raw`\bremote\s*(?:\(\s*${US_ENTITY}\s*\)|[-–—,:]\s*${US_ENTITY}(?=\s*(?:$|[).,;:|/]|\s(?:only|or|and|based|candidates|residents)\b)))`,
    'i'
  ),
  new RegExp(
    String.raw`\b(?:remote|work(?:ing)?\s+remotely|work\s+from\s+home)\s+(?:from\s+)?(?:anywhere\s+)?(?:in|within|across)\s+(?:the\s+)?(?:continental\s+)?${US_ENTITY}(?![\w-])`,
    'i'
  ),
  new RegExp(
    String.raw`\b(?:open|available)\s+to\s+(?:candidates|applicants|residents)\s+(?:located\s+)?(?:in|across|throughout)\s+(?:the\s+)?${US_ENTITY}(?![\w-])`,
    'i'
  ),
];

const DOWNGRADE_REASON_LABELS: ReadonlyArray<readonly [UsDowngradeReason, string]> = [
  ['evidence_missing', 'Evidence missing'],
  ['not_verbatim', 'Evidence not found verbatim in text'],
  ['no_us_cue', 'Evidence has no US cue'],
  ['other', 'Other'],
];
const DOWNGRADE_REASON_LABEL_MAP: Readonly<Record<UsDowngradeReason, string>> = Object.fromEntries(
  DOWNGRADE_REASON_LABELS
) as Readonly<Record<UsDowngradeReason, string>>;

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
      reprocessModel?: boolean;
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
  downgradeReasons?: UsDowngradeReasonCounts;
  downgradeSamples?: UsDowngradeSampleRow[];
  usDowngradeSamples?: UsDowngradeSampleRow[];
  sample: UsSampleRow[];
}

/**
 * @summary Wraps the first matched US rule cue in Markdown ** ** for rules-sourced evidence cells
 */
function highlightRuleCue(escapedCellText: string): string {
  for (const pattern of RULE_HIGHLIGHT_PATTERNS) {
    const match = pattern.exec(escapedCellText);
    if (match) {
      const idx = match.index;
      const cue = match[0];
      return `${escapedCellText.slice(0, idx)}**${cue}**${escapedCellText.slice(idx + cue.length)}`;
    }
  }
  return escapedCellText;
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

  if (report.downgradeReasons) {
    lines.push('', '#### Downgrade reasons', '| Reason | Count |', '|---|---|');
    for (const [key, label] of DOWNGRADE_REASON_LABELS) {
      lines.push(`| ${label} | ${report.downgradeReasons[key]} |`);
    }
  }

  const downgradeSamples = report.downgradeSamples ?? [];
  if (downgradeSamples.length > 0) {
    lines.push(
      '',
      `#### Downgrade examples (${downgradeSamples.length} rows)`,
      '| Model verdict | Reason | Model evidence |',
      '|---|---|---|'
    );
    for (const row of downgradeSamples) {
      const clipped = row.modelEvidence?.slice(0, US_SAMPLE_EVIDENCE_CHARS) ?? null;
      lines.push(
        `| ${row.modelVerdict} | ${DOWNGRADE_REASON_LABEL_MAP[row.reason]} | ${escapeCell(clipped)} |`
      );
    }
  }

  const usDowngradeSamples = report.usDowngradeSamples ?? [];
  if (usDowngradeSamples.length > 0) {
    lines.push(
      '',
      `#### US-verdict downgrades (${usDowngradeSamples.length} rows)`,
      '| Model verdict | Reason | Model evidence |',
      '|---|---|---|'
    );
    for (const row of usDowngradeSamples) {
      const clipped = row.modelEvidence?.slice(0, US_SAMPLE_EVIDENCE_CHARS) ?? null;
      lines.push(
        `| ${row.modelVerdict} | ${DOWNGRADE_REASON_LABEL_MAP[row.reason]} | ${escapeCell(clipped)} |`
      );
    }
  }

  if (report.sample.length > 0) {
    lines.push(
      '',
      `#### Evidence sample (${report.sample.length} rows)`,
      '| Location | Verdict | Source | Evidence |',
      '|---|---|---|---|'
    );
    for (const row of report.sample) {
      const clipped = row.evidence?.slice(0, US_SAMPLE_EVIDENCE_CHARS) ?? null;
      const escaped = escapeCell(clipped);
      const formattedEvidence = row.source === 'rules' ? highlightRuleCue(escaped) : escaped;
      lines.push(
        `| ${escapeCell(row.locationName)} | ${row.verdict} | ${row.source} | ${formattedEvidence} |`
      );
    }
  }

  return lines.join('\n');
}
