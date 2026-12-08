/**
 * @file US-eligibility pass runner
 * @summary Batched keyset loop running rules first and optional Gemini model second, persisting only decided verdicts and collecting a seeded 20-row evidence sample (L4)
 * @tags enrichment, us-eligibility, runner, batching, sampling, L4
 */

import { PrismaClient } from '@prisma/client';
import type { ModelStopReason } from '../model/modelStep';
import { countPendingUs, pickJobsForUs, UsPickedJob } from './picker';
import { extractUsEligibility } from './rules';
import {
  buildUsModelStep,
  UsDowngradeDetail,
  UsDowngradeReason,
  UsModelStep,
  UsModelStepCandidate,
} from './usModelStep';
import type { UsVerdict } from './validate';
import { carryUsEligibility, UsEligibilityWrite, UsVerdictSource, writeUsEligibility } from './writer';

export const US_ENRICH_BATCH_SIZE = 500;
export const US_SAMPLE_LIMIT = 20;
export const US_SAMPLE_EVIDENCE_CHARS = 240;
export const US_DOWNGRADE_SAMPLE_LIMIT = 10;

export type UsStopReason = 'done' | 'budget' | 'maxJobs';

export type UsDowngradeReasonCounts = Record<UsDowngradeReason, number>;
export type UsDowngradeSampleRow = UsDowngradeDetail;

export interface UsVerdictCounts {
  us: number;
  worldwide: number;
  not_us: number;
  unclear: number;
}

export interface UsSampleRow {
  locationName: string | null;
  verdict: UsVerdict;
  source: UsVerdictSource;
  evidence: string | null;
}

export interface UsEnrichOptions {
  maxJobs: number | null;
  budgetMin: number;
  dryRun: boolean;
  modelMaxCalls: number;
  batchSize?: number;
  runId?: string;
}

export interface UsEnrichDeps {
  pick: typeof pickJobsForUs;
  write: typeof writeUsEligibility;
  carry: typeof carryUsEligibility;
  count: typeof countPendingUs;
  modelStep: UsModelStep | null;
  now: () => number;
}

export interface UsEnrichResult {
  picked: number;
  rulesUs: number;
  modelCalls: number;
  verdicts: UsVerdictCounts;
  downgraded: number;
  downgradeReasons: UsDowngradeReasonCounts;
  downgradeSamples: UsDowngradeSampleRow[];
  modelErrors: number;
  modelTokensIn: number;
  modelTokensOut: number;
  written: number;
  /** model verdicts kept because title, location name and description were unchanged (BF-032) */
  carried: number;
  remaining: number;
  durationMs: number;
  stoppedBy: UsStopReason;
  modelStoppedBy: ModelStopReason | null;
  sample: UsSampleRow[];
}

/**
 * @summary Creates a fast deterministic PRNG seeded by the runId string for reproducible sample selection
 */
function createSeededRng(seedStr: string): () => number {
  let state = 2166136261;
  for (let i = 0; i < seedStr.length; i += 1) {
    state ^= seedStr.charCodeAt(i);
    state = Math.imul(state, 16777619);
  }
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @summary Reservoir-samples up to US_SAMPLE_LIMIT decided rows without storing IDs, titles, URLs, or companies
 */
function pushSampleRow(
  reservoir: UsSampleRow[],
  seenDecidedCount: number,
  candidate: UsSampleRow,
  nextRandom: () => number
): void {
  const sanitized: UsSampleRow = {
    locationName: candidate.locationName,
    verdict: candidate.verdict,
    source: candidate.source,
    evidence: candidate.evidence ? candidate.evidence.slice(0, US_SAMPLE_EVIDENCE_CHARS) : null,
  };
  if (reservoir.length < US_SAMPLE_LIMIT) {
    reservoir.push(sanitized);
    return;
  }
  const slot = Math.floor(nextRandom() * seenDecidedCount);
  if (slot < US_SAMPLE_LIMIT) {
    reservoir[slot] = sanitized;
  }
}

/**
 * @summary Reservoir-samples up to US_DOWNGRADE_SAMPLE_LIMIT downgraded model outputs with evidence capped at 240 chars
 */
function pushDowngradeSample(
  reservoir: UsDowngradeSampleRow[],
  seenCount: number,
  detail: UsDowngradeDetail,
  nextRandom: () => number
): void {
  const sanitized: UsDowngradeSampleRow = {
    modelVerdict: detail.modelVerdict,
    modelEvidence: detail.modelEvidence
      ? detail.modelEvidence.slice(0, US_SAMPLE_EVIDENCE_CHARS)
      : null,
    reason: detail.reason,
  };
  if (reservoir.length < US_DOWNGRADE_SAMPLE_LIMIT) {
    reservoir.push(sanitized);
    return;
  }
  const slot = Math.floor(nextRandom() * seenCount);
  if (slot < US_DOWNGRADE_SAMPLE_LIMIT) {
    reservoir[slot] = sanitized;
  }
}

/**
 * @summary True when a picked job's stored verdict came from the model and its title, location name and description are unchanged; rules-decided rows are always recomputed (BF-032)
 * @tags enrichment, us-eligibility, BF-032
 */
export function canCarryUsVerdict(job: UsPickedJob): boolean {
  return (
    job.storedSource === 'model' &&
    typeof job.inputHash === 'string' &&
    job.storedInputHash === job.inputHash
  );
}

/**
 * @summary Runs keyset-paginated US-eligibility enrichment (rules first, model second) with budget and cap guards
 */
export async function runUsEnrichment(
  prisma: PrismaClient,
  opts: UsEnrichOptions,
  deps?: Partial<UsEnrichDeps>
): Promise<UsEnrichResult> {
  const now = deps?.now ?? Date.now;
  const start = now();
  const budgetMs = opts.budgetMin * 60_000;
  const batchSize = opts.batchSize ?? US_ENRICH_BATCH_SIZE;
  const nextRandom = createSeededRng(opts.runId ?? String(start));

  const pick = deps?.pick ?? pickJobsForUs;
  const write = deps?.write ?? writeUsEligibility;
  const carry = deps?.carry ?? carryUsEligibility;
  const count = deps?.count ?? countPendingUs;
  const modelStep =
    deps && 'modelStep' in deps
      ? (deps.modelStep ?? null)
      : buildUsModelStep(process.env, {
          maxCalls: opts.modelMaxCalls,
          deadlineAt: start + budgetMs - 30_000,
        });

  let picked = 0;
  let rulesUs = 0;
  let modelCalls = 0;
  let downgraded = 0;
  let modelErrors = 0;
  let written = 0;
  let carried = 0;
  let decidedSeen = 0;
  let downgradesSeen = 0;
  let afterId: string | undefined;
  let stoppedBy: UsStopReason = 'done';
  const verdicts: UsVerdictCounts = { us: 0, worldwide: 0, not_us: 0, unclear: 0 };
  const downgradeReasons: UsDowngradeReasonCounts = {
    evidence_missing: 0,
    not_verbatim: 0,
    no_us_cue: 0,
    other: 0,
  };
  const sample: UsSampleRow[] = [];
  const downgradeSamples: UsDowngradeSampleRow[] = [];

  for (;;) {
    if (now() - start >= budgetMs) {
      stoppedBy = 'budget';
      break;
    }
    if (opts.maxJobs !== null && picked >= opts.maxJobs) {
      stoppedBy = 'maxJobs';
      break;
    }

    const limit = opts.maxJobs === null ? batchSize : Math.min(batchSize, opts.maxJobs - picked);
    const batch: UsPickedJob[] = await pick(prisma, { limit, afterId });

    if (batch.length === 0) {
      stoppedBy = 'done';
      break;
    }

    picked += batch.length;
    const writes: UsEligibilityWrite[] = [];
    const unresolved: UsModelStepCandidate[] = [];
    const carryRows: Array<{ id: string; descHash: string }> = [];
    const jobById = new Map<string, UsPickedJob>();

    for (const job of batch) {
      jobById.set(job.id, job);
      const ruleMatch = extractUsEligibility({
        title: job.title,
        location: job.locationName,
        descriptionPlain: job.descriptionPlain,
      });

      if (ruleMatch) {
        rulesUs += 1;
        verdicts.us += 1;
        decidedSeen += 1;
        pushSampleRow(
          sample,
          decidedSeen,
          {
            locationName: job.locationName,
            verdict: 'us',
            source: 'rules',
            evidence: ruleMatch.evidence,
          },
          nextRandom
        );
        writes.push({
          id: job.id,
          eligible: true,
          confidence: 'high',
          source: 'rules',
          evidence: ruleMatch.evidence,
          descHash: job.descHash,
          inputHash: job.inputHash ?? null,
        });
      } else if (canCarryUsVerdict(job)) {
        carryRows.push({ id: job.id, descHash: job.descHash });
      } else {
        unresolved.push({
          id: job.id,
          title: job.title,
          locationName: job.locationName,
          workplaceType: job.workplaceType,
          descriptionPlain: job.descriptionPlain,
        });
      }
    }

    if (modelStep && unresolved.length > 0 && !modelStep.exhausted) {
      const modelOut = await modelStep.run(unresolved);
      modelCalls += modelOut.modelCalls;
      downgraded += modelOut.downgraded;
      modelErrors += modelOut.modelErrors;

      for (const detail of modelOut.downgrades) {
        downgradeReasons[detail.reason] += 1;
        downgradesSeen += 1;
        pushDowngradeSample(downgradeSamples, downgradesSeen, detail, nextRandom);
      }

      for (const [id, validated] of modelOut.results) {
        const job = jobById.get(id);
        if (!job) {
          continue;
        }
        verdicts[validated.verdict] += 1;
        decidedSeen += 1;
        pushSampleRow(
          sample,
          decidedSeen,
          {
            locationName: job.locationName,
            verdict: validated.verdict,
            source: 'model',
            evidence: validated.evidence,
          },
          nextRandom
        );
        writes.push({
          id: job.id,
          eligible: validated.eligible,
          confidence: validated.confidence,
          source: 'model',
          evidence: validated.evidence,
          descHash: job.descHash,
          inputHash: job.inputHash ?? null,
        });
      }
    }

    if (opts.dryRun) {
      carried += carryRows.length;
    }
    if (!opts.dryRun && writes.length > 0) {
      written += await write(prisma, writes);
    }
    if (!opts.dryRun && carryRows.length > 0) {
      carried += await carry(prisma, carryRows);
    }

    afterId = batch[batch.length - 1].id;
  }

  const remaining = await count(prisma);
  const usage = modelStep?.usage() ?? { calls: 0, promptTokens: 0, outputTokens: 0 };
  const modelStoppedBy: ModelStopReason | null = modelStep ? modelStep.stoppedBy : null;
  const durationMs = Math.max(0, now() - start);

  return {
    picked,
    rulesUs,
    modelCalls,
    verdicts,
    downgraded,
    downgradeReasons,
    downgradeSamples,
    modelErrors,
    modelTokensIn: usage.promptTokens,
    modelTokensOut: usage.outputTokens,
    written,
    carried,
    remaining,
    durationMs,
    stoppedBy,
    modelStoppedBy,
    sample,
  };
}
