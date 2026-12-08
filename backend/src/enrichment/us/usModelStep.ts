/**
 * @file US-eligibility enrichment model step
 * @summary Mirrors ModelStep (../model/modelStep.ts) to classify unresolved null-country jobs with bounded concurrency, caps, deadlines, and verbatim validation (L4)
 * @tags enrichment, us-eligibility, model, step, concurrency, L4
 */

import { AdaptiveLimiter, createLimiter } from '../../lib/Concurrency';
import { DEFAULT_GEMINI_MODEL, GeminiClient, GenerateJsonOptions } from '../model/GeminiClient';
import { ModelCallError, ModelUsage } from '../model/ModelClient';
import type { ModelStopReason } from '../model/modelStep';
import { normalizeForMatch } from '../model/validate';
import { buildUsUserPrompt, US_RESPONSE_SCHEMA, US_SYSTEM_PROMPT } from './prompt';
import {
  US_VERDICTS,
  UsModelAnswer,
  UsValidatedVerdict,
  UsValidationInput,
  UsVerdict,
  stripPromptLabel,
  validateUsAnswer,
} from './validate';

export const US_MODEL_CONCURRENCY = 4;
const MAX_REPORTED_DOWNGRADE_CHARS = 240;

export type UsDowngradeReason = 'evidence_missing' | 'not_verbatim' | 'no_us_cue' | 'other';

export interface UsDowngradeDetail {
  modelVerdict: UsVerdict;
  modelEvidence: string | null;
  reason: UsDowngradeReason;
}

export interface UsModelStepCandidate {
  id: string;
  title: string;
  locationName?: string | null;
  workplaceType?: string | null;
  descriptionPlain: string;
}

export interface UsJsonClient {
  generateJson<T>(opts: GenerateJsonOptions<T>): Promise<T>;
}

export interface UsModelStepOptions {
  client: UsJsonClient;
  maxCalls: number;
  deadlineAt?: number;
  now?: () => number;
  log?: (line: string) => void;
  usage?: () => ModelUsage;
}

export interface UsModelStepOutput {
  results: Map<string, UsValidatedVerdict>;
  modelCalls: number;
  downgraded: number;
  modelErrors: number;
  downgrades: UsDowngradeDetail[];
}

const VALID_VERDICT_SET: ReadonlySet<string> = new Set(US_VERDICTS);

/**
 * @summary Classifies why a model response was downgraded by validateUsAnswer without re-implementing validation rules (prompt label stripped first, FP4)
 * @tags enrichment, us-eligibility, validator, FP4
 */
export function classifyDowngradeReason(
  input: UsValidationInput,
  answer: UsModelAnswer
): UsDowngradeReason {
  if (answer.evidence === null || answer.evidence.trim().length === 0) {
    return 'evidence_missing';
  }
  const evidence = stripPromptLabel(answer.evidence);
  const haystack = normalizeForMatch(
    `${input.title}\n${input.locationName ?? ''}\n${input.descriptionPlain}`
  );
  const normalized = normalizeForMatch(evidence);
  if (!haystack.includes(normalized)) {
    return 'not_verbatim';
  }
  if (normalized.length < 6 || normalized.length > 300) {
    return 'other';
  }
  return answer.verdict === 'us' ? 'no_us_cue' : 'other';
}

/**
 * @summary Parses raw JSON from Gemini into UsModelAnswer or throws ModelCallError('bad_json', 200, attempts)
 */
export function parseUsModelAnswer(rawText: string, attempts: number): UsModelAnswer {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new ModelCallError('bad_json', 200, attempts);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ModelCallError('bad_json', 200, attempts);
  }

  const obj = parsed as Record<string, unknown>;
  const { verdict, evidence } = obj;
  const validVerdict = typeof verdict === 'string' && VALID_VERDICT_SET.has(verdict);
  const validEvidence = evidence === null || typeof evidence === 'string';

  if (!validVerdict || !validEvidence) {
    throw new ModelCallError('bad_json', 200, attempts);
  }

  return {
    verdict: verdict as UsVerdict,
    evidence: evidence as string | null,
  };
}

/**
 * Mirrors ModelStep (`../model/modelStep.ts`) without mutating E3's ModelStep class:
 * probes the first candidate before fanning out up to concurrency 4, enforces call caps and deadlines,
 * stops immediately on fatal 400-404 errors, and omits errored/uncalled rows so they retry next run.
 */
export class UsModelStep {
  readonly limiter: AdaptiveLimiter;
  stoppedBy: ModelStopReason;

  private readonly client: UsJsonClient;
  private readonly maxCalls: number;
  private readonly deadlineAt?: number;
  private readonly nowFn: () => number;
  private readonly logFn: (line: string) => void;
  private readonly usageFn?: () => ModelUsage;
  private totalCalls = 0;
  private fatalLogged = false;

  /**
   * @summary Initializes a UsModelStep with concurrency 4, call cap, and optional wall-clock deadline
   */
  constructor(opts: UsModelStepOptions) {
    this.client = opts.client;
    this.maxCalls = Math.max(0, opts.maxCalls);
    this.deadlineAt = opts.deadlineAt;
    this.nowFn = opts.now ?? Date.now;
    this.logFn = opts.log ?? ((line) => console.log(line));
    this.usageFn = opts.usage;
    this.limiter = createLimiter(US_MODEL_CONCURRENCY, { minConcurrency: 1 });
    this.stoppedBy = this.maxCalls <= 0 ? 'maxCalls' : 'done';
  }

  /**
   * @summary True once the step hits its call cap, deadline, or a fatal error for the rest of the run
   */
  get exhausted(): boolean {
    return this.stoppedBy !== 'done';
  }

  /**
   * @summary Returns cumulative call and token counters from the underlying Gemini client if available
   */
  usage(): ModelUsage {
    return this.usageFn?.() ?? { calls: 0, promptTokens: 0, outputTokens: 0 };
  }

  /**
   * @summary Evaluates rules-unresolved null-country jobs and returns only received & validated verdicts
   */
  async run(candidates: UsModelStepCandidate[]): Promise<UsModelStepOutput> {
    const results = new Map<string, UsValidatedVerdict>();
    const downgrades: UsDowngradeDetail[] = [];
    let modelCalls = 0;
    let downgraded = 0;
    let modelErrors = 0;

    if (this.exhausted || candidates.length === 0) {
      return { results, modelCalls, downgraded, modelErrors, downgrades };
    }

    const processOne = async (job: UsModelStepCandidate): Promise<void> => {
      try {
        await this.limiter(async () => {
          if (this.stoppedBy === 'fatal') {
            return;
          }
          if (this.totalCalls >= this.maxCalls) {
            if (this.stoppedBy === 'done') {
              this.stoppedBy = 'maxCalls';
            }
            return;
          }
          if (this.deadlineAt !== undefined && this.nowFn() >= this.deadlineAt) {
            if (this.stoppedBy === 'done') {
              this.stoppedBy = 'deadline';
            }
            return;
          }

          this.totalCalls += 1;
          if (this.totalCalls >= this.maxCalls && this.stoppedBy === 'done') {
            this.stoppedBy = 'maxCalls';
          }
          modelCalls += 1;

          const answer = await this.client.generateJson({
            systemPrompt: US_SYSTEM_PROMPT,
            userPrompt: buildUsUserPrompt({
              title: job.title,
              locationName: job.locationName,
              workplaceType: job.workplaceType,
              descriptionPlain: job.descriptionPlain,
            }),
            schema: US_RESPONSE_SCHEMA,
            parse: parseUsModelAnswer,
          });
          this.limiter.onSuccess();

          const validationInput: UsValidationInput = {
            title: job.title,
            locationName: job.locationName,
            descriptionPlain: job.descriptionPlain,
          };
          const validated = validateUsAnswer(validationInput, answer);
          if (validated.downgraded) {
            downgraded += 1;
            const trimmedModelEvidence = answer.evidence?.trim() ?? '';
            downgrades.push({
              modelVerdict: answer.verdict,
              modelEvidence:
                trimmedModelEvidence.length > 0
                  ? trimmedModelEvidence.slice(0, MAX_REPORTED_DOWNGRADE_CHARS)
                  : null,
              reason: classifyDowngradeReason(validationInput, answer),
            });
          }
          results.set(job.id, validated);
        });
      } catch (err) {
        modelErrors += 1;
        if (err instanceof ModelCallError) {
          if (err.responded) {
            this.limiter.onSuccess();
          }
          if (err.fatal) {
            this.stoppedBy = 'fatal';
            if (!this.fatalLogged) {
              this.fatalLogged = true;
              this.logFn(
                `US model step stopped: Gemini returned HTTP ${err.status}; remaining unresolved rows left pending.`
              );
            }
          }
        }
      }
    };

    // Probe the first candidate before fanning out concurrently so fatal auth/billing errors stop after 1 call.
    if (this.totalCalls === 0) {
      await processOne(candidates[0]);
      if (this.exhausted || candidates.length === 1) {
        return { results, modelCalls, downgraded, modelErrors, downgrades };
      }
      await Promise.all(candidates.slice(1).map((job) => processOne(job)));
      return { results, modelCalls, downgraded, modelErrors, downgrades };
    }

    await Promise.all(candidates.map((job) => processOne(job)));
    return { results, modelCalls, downgraded, modelErrors, downgrades };
  }
}

/**
 * @summary Builds a UsModelStep only when GEMINI_ENABLED === 'true' and GEMINI_API_KEY is non-empty
 */
export function buildUsModelStep(
  env: NodeJS.ProcessEnv,
  opts: { maxCalls: number; deadlineAt?: number; log?: (line: string) => void }
): UsModelStep | null {
  const log = opts.log ?? ((line) => console.log(line));
  const enabled = env.GEMINI_ENABLED === 'true';
  const apiKey = env.GEMINI_API_KEY?.trim() ?? '';

  if (!enabled || apiKey.length === 0) {
    log(
      "US model step off (GEMINI_ENABLED is not 'true' or GEMINI_API_KEY is not set); rules decide explicit US rows only."
    );
    return null;
  }

  const configuredModel = env.GEMINI_MODEL?.trim() || undefined;
  const resolvedModel = configuredModel ?? DEFAULT_GEMINI_MODEL;

  const stepRef: { current?: UsModelStep } = {};
  const client = new GeminiClient({
    apiKey,
    model: configuredModel,
    onRateLimit: () => stepRef.current?.limiter.onRateLimit(),
  });
  stepRef.current = new UsModelStep({
    client,
    maxCalls: opts.maxCalls,
    deadlineAt: opts.deadlineAt,
    log,
    usage: () => client.getUsage(),
  });

  log(`US model step on: model ${resolvedModel}, max ${opts.maxCalls} calls.`);
  return stepRef.current;
}
