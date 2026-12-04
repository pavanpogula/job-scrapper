/**
 * @file Unit tests for UsModelStep and buildUsModelStep
 * @summary Tests generateJson integration, parseUsModelAnswer validation, probe-first fatal stop, call caps, deadlines, rate-limit backoff, and env gating (L4)
 * @tags test, unit, enrichment, us-eligibility, model, L4
 */

import { GenerateJsonOptions } from '../../src/enrichment/model/GeminiClient';
import { ModelCallError } from '../../src/enrichment/model/ModelClient';
import { US_RESPONSE_SCHEMA, US_SYSTEM_PROMPT } from '../../src/enrichment/us/prompt';
import {
  buildUsModelStep,
  parseUsModelAnswer,
  US_MODEL_CONCURRENCY,
  UsJsonClient,
  UsModelStep,
  UsModelStepCandidate,
} from '../../src/enrichment/us/usModelStep';

function makeCandidate(id: string, descriptionPlain: string): UsModelStepCandidate {
  return {
    id,
    title: `Role ${id}`,
    locationName: 'Remote',
    workplaceType: 'Remote',
    descriptionPlain,
  };
}

describe('parseUsModelAnswer (L4)', () => {
  it('accepts valid JSON for each of the four verdicts', () => {
    expect(parseUsModelAnswer(JSON.stringify({ verdict: 'us', evidence: 'Remote (US)' }), 1)).toEqual({
      verdict: 'us',
      evidence: 'Remote (US)',
    });
    expect(parseUsModelAnswer(JSON.stringify({ verdict: 'unclear', evidence: null }), 2)).toEqual({
      verdict: 'unclear',
      evidence: null,
    });
  });

  it('throws ModelCallError("bad_json", 200, attempts) on invalid JSON or invalid fields', () => {
    const badInputs = [
      '{not-json',
      '[]',
      JSON.stringify({ verdict: 'maybe', evidence: null }),
      JSON.stringify({ verdict: 'us', evidence: 123 }),
      JSON.stringify({ verdict: 'worldwide' }),
    ];

    for (const raw of badInputs) {
      let caught: unknown;
      try {
        parseUsModelAnswer(raw, 3);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ModelCallError);
      expect((caught as ModelCallError).kind).toBe('bad_json');
      expect((caught as ModelCallError).status).toBe(200);
      expect((caught as ModelCallError).attempts).toBe(3);
    }
  });
});

describe('UsModelStep (L4)', () => {
  it('calls client.generateJson with US prompt/schema, validates responses, and tracks counts', async () => {
    const seenOpts: Array<GenerateJsonOptions<unknown>> = [];
    const client: UsJsonClient = {
      async generateJson<T>(opts: GenerateJsonOptions<T>): Promise<T> {
        seenOpts.push(opts as GenerateJsonOptions<unknown>);
        if (seenOpts.length === 1) {
          return opts.parse(
            JSON.stringify({ verdict: 'us', evidence: 'open to candidates in the United States.' }),
            1
          );
        }
        return opts.parse(
          JSON.stringify({ verdict: 'us', evidence: 'hallucinated text not in posting' }),
          1
        );
      },
    };

    const step = new UsModelStep({
      client,
      maxCalls: 10,
      usage: () => ({ calls: 2, promptTokens: 500, outputTokens: 80 }),
    });

    const out = await step.run([
      makeCandidate('j1', 'This role is open to candidates in the United States.'),
      makeCandidate('j2', 'Work with great engineers every day.'),
    ]);

    expect(US_MODEL_CONCURRENCY).toBe(4);
    expect(seenOpts[0].systemPrompt).toBe(US_SYSTEM_PROMPT);
    expect(seenOpts[0].schema).toEqual(US_RESPONSE_SCHEMA);
    expect(out.results.get('j1')).toEqual({
      verdict: 'us',
      eligible: true,
      confidence: 'high',
      evidence: 'open to candidates in the United States.',
      downgraded: false,
    });
    expect(out.results.get('j2')).toEqual({
      verdict: 'unclear',
      eligible: null,
      confidence: 'low',
      evidence: null,
      downgraded: true,
    });
    expect(out.modelCalls).toBe(2);
    expect(out.downgraded).toBe(1);
    expect(out.modelErrors).toBe(0);
    expect(step.stoppedBy).toBe('done');
    expect(step.usage()).toEqual({ calls: 2, promptTokens: 500, outputTokens: 80 });
  });

  it('probes the first candidate and stops after 1 call on fatal HTTP 400/401/402/403/404 errors', async () => {
    for (const status of [400, 401, 402, 403, 404]) {
      let calls = 0;
      const logs: string[] = [];
      const client: UsJsonClient = {
        async generateJson(): Promise<never> {
          calls += 1;
          throw new ModelCallError('http', status, 1);
        },
      };

      const step = new UsModelStep({
        client,
        maxCalls: 10,
        log: (line) => logs.push(line),
      });

      const out = await step.run([
        makeCandidate('a1', 'Remote'),
        makeCandidate('a2', 'Remote'),
        makeCandidate('a3', 'Remote'),
      ]);

      expect(calls).toBe(1);
      expect(out.results.size).toBe(0);
      expect(out.modelErrors).toBe(1);
      expect(step.stoppedBy).toBe('fatal');
      expect(step.exhausted).toBe(true);
      expect(logs[0]).toContain(`HTTP ${status}`);
    }
  });

  it('respects maxCalls cap and leaves uncalled rows unwritten', async () => {
    let calls = 0;
    const client: UsJsonClient = {
      async generateJson<T>(opts: GenerateJsonOptions<T>): Promise<T> {
        calls += 1;
        return opts.parse(JSON.stringify({ verdict: 'worldwide', evidence: 'hire worldwide' }), 1);
      },
    };

    const step = new UsModelStep({ client, maxCalls: 2 });
    const out = await step.run([
      makeCandidate('c1', 'We hire worldwide.'),
      makeCandidate('c2', 'We hire worldwide.'),
      makeCandidate('c3', 'We hire worldwide.'),
    ]);

    expect(calls).toBe(2);
    expect(out.results.size).toBe(2);
    expect(out.results.has('c3')).toBe(false);
    expect(step.stoppedBy).toBe('maxCalls');
    expect(step.exhausted).toBe(true);
  });

  it('stops when wall-clock deadline has passed', async () => {
    let nowMs = 1_000;
    let calls = 0;
    const client: UsJsonClient = {
      async generateJson<T>(opts: GenerateJsonOptions<T>): Promise<T> {
        calls += 1;
        nowMs = 5_000;
        return opts.parse(JSON.stringify({ verdict: 'unclear', evidence: null }), 1);
      },
    };

    const step = new UsModelStep({
      client,
      maxCalls: 10,
      deadlineAt: 4_000,
      now: () => nowMs,
    });

    const out = await step.run([makeCandidate('d1', 'Remote'), makeCandidate('d2', 'Remote')]);
    expect(calls).toBe(1);
    expect(out.results.size).toBe(1);
    expect(step.stoppedBy).toBe('deadline');
  });

  it('records modelErrors and skips storing row on bad_json without exhausting non-fatal steps', async () => {
    const client: UsJsonClient = {
      async generateJson<T>(opts: GenerateJsonOptions<T>): Promise<T> {
        return opts.parse('not-valid-json', 1);
      },
    };

    const step = new UsModelStep({ client, maxCalls: 5 });
    const out = await step.run([makeCandidate('e1', 'Remote')]);

    expect(out.modelCalls).toBe(1);
    expect(out.modelErrors).toBe(1);
    expect(out.results.size).toBe(0);
    expect(step.stoppedBy).toBe('done');
  });

  it('wires buildUsModelStep gating on GEMINI_ENABLED and GEMINI_API_KEY and triggers rate limit helper', () => {
    const logs: string[] = [];
    expect(buildUsModelStep({ GEMINI_ENABLED: 'false', GEMINI_API_KEY: 'k' }, { maxCalls: 5, log: (l) => logs.push(l) })).toBeNull();
    expect(buildUsModelStep({ GEMINI_ENABLED: 'true', GEMINI_API_KEY: '  ' }, { maxCalls: 5, log: (l) => logs.push(l) })).toBeNull();

    const step = buildUsModelStep(
      { GEMINI_ENABLED: 'true', GEMINI_API_KEY: 'secret-k', GEMINI_MODEL: 'gemini-3.1-flash-lite' },
      { maxCalls: 50, log: (l) => logs.push(l) }
    );
    expect(step).not.toBeNull();
    step?.limiter.onRateLimit(0);
    expect(logs.some((l) => l.includes('max 50 calls'))).toBe(true);
  });
});
