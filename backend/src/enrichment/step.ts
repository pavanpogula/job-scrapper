/**
 * @file Enrichment Step Contract & Registry
 * @summary Defines the pluggable enrichment step interface, shared counters, and default step factory registry
 * @tags enrichment, step, pipeline, registry, BF-027
 */

import { AttrsConfidence, AttrsSource, EnrichmentInput, JobAttributes } from './types';
import { buildModelStep } from './model/modelStep';
import { createRulesStep } from './rulesStep';

/**
 * @summary The stored attribute answer of a picked job, used to carry it forward or keep a model answer (BF-032)
 * @tags enrichment, BF-032
 */
export interface StoredAttrs {
  inputHash: string | null;
  version: number | null;
  modelVersion: number | null;
  source: AttrsSource | null;
  experienceMinYears: number | null;
  clearanceRequired: boolean;
  evidence: JobAttributes['evidence'];
}

export interface PickedJob extends EnrichmentInput {
  attrsConfidence: AttrsConfidence | null;
  descHash: string;
  /** attrsInputHash of the current title + description (BF-032); absent in older callers */
  inputHash?: string;
  /** stored answer (BF-032); absent in older callers */
  stored?: StoredAttrs;
}

export interface EnrichCounts {
  picked: number;
  rulesHigh: number;
  rulesLow: number;
  modelCalls: number;
  modelAccepted: number;
  modelRejected: number;
  modelErrors: number;
  modelTokensIn: number;
  modelTokensOut: number;
  written: number;
  /** picked rows whose input was unchanged: only attrsDescHash was moved forward (BF-032) */
  carried: number;
  /** rows whose stored model answer was kept because the rules still gave low (BF-032) */
  modelKept: number;
}

export interface StepRunContext {
  counts: EnrichCounts;
  modelTried: Set<string>;
  modelMaxCalls: number;
}

export interface EnrichmentStep {
  readonly name: 'rules' | 'model';
  readonly exhausted?: boolean;
  run(
    jobs: PickedJob[],
    prior: Map<string, JobAttributes>,
    ctx?: StepRunContext
  ): Promise<Map<string, JobAttributes>>;
}

export interface StepOptions {
  modelMaxCalls: number;
  env: NodeJS.ProcessEnv;
  deadlineAt: number;
}

export type StepFactory = (opts: StepOptions) => EnrichmentStep | null;

/** Default pipeline steps run on each batch: rules first, optional Gemini model step when enabled. */
export const DEFAULT_STEP_FACTORIES: StepFactory[] = [
  () => createRulesStep(),
  (o: StepOptions) =>
    buildModelStep(o.env, { maxCalls: o.modelMaxCalls, deadlineAt: o.deadlineAt }),
];

/**
 * @summary Instantiates enabled enrichment steps in factory order, dropping disabled null entries
 */
export function buildSteps(
  opts: StepOptions,
  factories: StepFactory[] = DEFAULT_STEP_FACTORIES
): EnrichmentStep[] {
  const steps: EnrichmentStep[] = [];
  for (const factory of factories) {
    const step = factory(opts);
    if (step !== null) {
      steps.push(step);
    }
  }
  return steps;
}

/**
 * @summary Returns true when an active, non-exhausted model step should receive low-confidence rows
 */
export function isModelEnabled(steps: EnrichmentStep[]): boolean {
  return steps.some((s) => s.name === 'model' && !s.exhausted);
}

/**
 * @summary Returns true when a model step is registered, ignoring exhausted state, for remaining counts
 */
export function hasModelStep(steps: EnrichmentStep[]): boolean {
  return steps.some((s) => s.name === 'model');
}

/**
 * @summary Creates a zeroed EnrichCounts object for a new enrichment pass
 */
export function emptyCounts(): EnrichCounts {
  return {
    picked: 0,
    rulesHigh: 0,
    rulesLow: 0,
    modelCalls: 0,
    modelAccepted: 0,
    modelRejected: 0,
    modelErrors: 0,
    modelTokensIn: 0,
    modelTokensOut: 0,
    written: 0,
    carried: 0,
    modelKept: 0,
  };
}
