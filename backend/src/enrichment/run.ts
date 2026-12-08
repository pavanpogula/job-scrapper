/**
 * @file Enrichment Pass Runner
 * @summary Batched sequential enrichment loop with keyset pagination, budget enforcement, max-jobs cap, dry run, and remaining count (BF-027)
 * @tags enrichment, runner, batching, budget, BF-027
 */

import { PrismaClient } from '@prisma/client';
import { pickJobsForEnrichment, countPickable } from './picker';
import type { ModelUsage } from './model/ModelClient';
import type { ModelStopReason } from './model/modelStep';
import * as stepModule from './step';
import type { EnrichCounts, EnrichmentStep, PickedJob, StepRunContext } from './step';
import type { JobAttributes } from './types';
import { carryAttributes, writeAttributes, AttributeWrite } from './writer';
import { ATTRS_MODEL_VERSION, ATTRS_RULES_VERSION } from './version';

export const ENRICH_BATCH_SIZE = 500;

export type StopReason = 'done' | 'budget' | 'maxJobs';

export interface EnrichOptions {
  maxJobs: number | null;
  budgetMin: number;
  dryRun: boolean;
  modelMaxCalls: number;
  batchSize?: number;
}

export interface EnrichDeps {
  pick: typeof pickJobsForEnrichment;
  write: typeof writeAttributes;
  carry: typeof carryAttributes;
  count: typeof countPickable;
  steps: EnrichmentStep[];
  now: () => number;
}

export interface EnrichResult extends EnrichCounts {
  remaining: number;
  durationMs: number;
  stoppedBy: StopReason;
  modelStoppedBy: ModelStopReason | null;
  descBytes: number;
}

interface ModelStepLike extends EnrichmentStep {
  stoppedBy?: ModelStopReason;
  usage?: () => ModelUsage;
}

/**
 * @summary True when a picked job's title + description and the rules version are unchanged and no model retry is due, so the stored answer is carried forward (BF-032)
 * @tags enrichment, BF-032
 */
export function canCarryForward(job: PickedJob, modelEnabled: boolean): boolean {
  const stored = job.stored;
  if (!stored || !job.inputHash || stored.inputHash !== job.inputHash) {
    return false;
  }
  if (stored.version !== ATTRS_RULES_VERSION) {
    return false;
  }
  const modelRetryDue =
    modelEnabled &&
    job.attrsConfidence === 'low' &&
    (stored.modelVersion === null || stored.modelVersion < ATTRS_MODEL_VERSION);
  return !modelRetryDue;
}

/**
 * @summary For rows whose input is unchanged and whose rules result is still low, reuses what the current model version already did: a stored model answer replaces the low result; a row the model tried and rejected keeps its tried marker. Neither is sent to the model again (BF-032)
 * @tags enrichment, model, BF-032
 * @returns number of stored model answers kept (rejected rows are marked in `kept` but not counted)
 */
export function keepStoredModelAnswers(
  jobs: PickedJob[],
  prior: Map<string, JobAttributes>,
  kept: Map<string, number>
): number {
  let n = 0;
  for (const job of jobs) {
    const stored = job.stored;
    const current = prior.get(job.id);
    if (
      !stored ||
      !current ||
      current.confidence !== 'low' ||
      stored.modelVersion !== ATTRS_MODEL_VERSION ||
      !job.inputHash ||
      stored.inputHash !== job.inputHash
    ) {
      continue;
    }
    kept.set(job.id, stored.modelVersion);
    if (stored.source !== 'model') {
      continue;
    }
    prior.set(job.id, {
      experienceMinYears: stored.experienceMinYears,
      clearanceRequired: stored.clearanceRequired,
      confidence: 'high',
      source: 'model',
      evidence: { ...stored.evidence },
    });
    n += 1;
  }
  return n;
}

/**
 * @summary Runs sequential keyset batches of job attribute enrichment until exhausted, capped, or budget expires
 */
export async function runEnrichment(
  prisma: PrismaClient,
  opts: EnrichOptions,
  deps?: Partial<EnrichDeps>
): Promise<EnrichResult> {
  const now = deps?.now ?? Date.now;
  const start = now();
  const budgetMs = opts.budgetMin * 60_000;
  const batchSize = opts.batchSize ?? ENRICH_BATCH_SIZE;

  const pick = deps?.pick ?? pickJobsForEnrichment;
  const write = deps?.write ?? writeAttributes;
  const carry = deps?.carry ?? carryAttributes;
  const count = deps?.count ?? countPickable;
  const steps =
    deps?.steps ??
    stepModule.buildSteps({
      modelMaxCalls: opts.modelMaxCalls,
      env: process.env,
      deadlineAt: start + budgetMs - 30_000,
    });

  const counts = stepModule.emptyCounts();
  let descBytes = 0;
  let afterId: string | undefined;
  let stoppedBy: StopReason = 'done';

  for (;;) {
    if (now() - start >= budgetMs) {
      stoppedBy = 'budget';
      break;
    }
    if (opts.maxJobs !== null && counts.picked >= opts.maxJobs) {
      stoppedBy = 'maxJobs';
      break;
    }

    const limit =
      opts.maxJobs === null ? batchSize : Math.min(batchSize, opts.maxJobs - counts.picked);
    const modelEnabled = stepModule.isModelEnabled(steps);
    const batch = await pick(prisma, {
      limit,
      afterId,
      modelEnabled,
    });

    if (batch.length === 0) {
      stoppedBy = 'done';
      break;
    }

    counts.picked += batch.length;
    for (const job of batch) {
      descBytes += Buffer.byteLength(job.descriptionPlain, 'utf8');
    }

    const carried: PickedJob[] = [];
    const toRun: PickedJob[] = [];
    for (const job of batch) {
      (canCarryForward(job, modelEnabled) ? carried : toRun).push(job);
    }
    if (opts.dryRun) {
      counts.carried += carried.length;
    }

    const ctx: StepRunContext = {
      counts,
      modelTried: new Set<string>(),
      modelMaxCalls: opts.modelMaxCalls,
    };
    const prior = new Map<string, JobAttributes>();

    const kept = new Map<string, number>();
    let keptApplied = false;
    for (const step of steps) {
      if (toRun.length === 0) {
        break;
      }
      if (step.name === 'model' && !keptApplied) {
        counts.modelKept += keepStoredModelAnswers(toRun, prior, kept);
        keptApplied = true;
      }
      const stepJobs = step.name === 'model' ? toRun.filter((job) => !kept.has(job.id)) : toRun;
      const stepResults = await step.run(stepJobs, prior, ctx);
      for (const [id, attrs] of stepResults) {
        prior.set(id, attrs);
      }
    }
    if (!keptApplied) {
      counts.modelKept += keepStoredModelAnswers(toRun, prior, kept);
    }

    const rows: AttributeWrite[] = toRun.map((job) => {
      const attrs = prior.get(job.id);
      if (!attrs) {
        throw new Error(`Enrichment pipeline produced no attributes for job ${job.id}`);
      }
      return {
        id: job.id,
        attrs,
        descHash: job.descHash,
        modelTried: ctx.modelTried.has(job.id),
        inputHash: job.inputHash ?? null,
        keptModelVersion: kept.get(job.id) ?? null,
      };
    });

    if (!opts.dryRun) {
      if (rows.length > 0) {
        counts.written += await write(prisma, rows);
      }
      if (carried.length > 0) {
        counts.carried += await carry(
          prisma,
          carried.map((job) => ({ id: job.id, descHash: job.descHash }))
        );
      }
    }

    afterId = batch[batch.length - 1].id;
  }

  const remaining = await count(prisma, {
    modelEnabled: stepModule.hasModelStep(steps),
  });
  const modelStep = steps.find((s): s is ModelStepLike => s.name === 'model');
  let modelStoppedBy: ModelStopReason | null = null;
  if (modelStep) {
    if (typeof modelStep.usage === 'function') {
      const u = modelStep.usage();
      counts.modelTokensIn = u.promptTokens;
      counts.modelTokensOut = u.outputTokens;
    }
    modelStoppedBy =
      typeof modelStep.stoppedBy === 'string'
        ? modelStep.stoppedBy
        : modelStep.exhausted
          ? 'maxCalls'
          : 'done';
  }
  const durationMs = Math.max(0, now() - start);

  return {
    ...counts,
    remaining,
    durationMs,
    stoppedBy,
    modelStoppedBy,
    descBytes,
  };
}
