/**
 * @file EnrichInputHash.test.ts
 * @summary BF-032: enrichment reuses stored answers when title/description (and US location) did not change, keeps model answers over low rules results, and still retries never-tried low rows
 * @tags unit, enrichment, us-eligibility, BF-032
 */

import { PrismaClient } from '@prisma/client';
import { attrsInputHash, usInputHash } from '../../src/enrichment/text';
import { canCarryForward, keepStoredModelAnswers, runEnrichment } from '../../src/enrichment/run';
import { createRulesStep } from '../../src/enrichment/rulesStep';
import type { EnrichmentStep, PickedJob, StoredAttrs } from '../../src/enrichment/step';
import type { JobAttributes } from '../../src/enrichment/types';
import { ATTRS_MODEL_VERSION, ATTRS_RULES_VERSION } from '../../src/enrichment/version';
import type { AttributeWrite } from '../../src/enrichment/writer';
import { canCarryUsVerdict, runUsEnrichment } from '../../src/enrichment/us/run';
import type { UsPickedJob } from '../../src/enrichment/us/picker';
import type { UsEligibilityWrite } from '../../src/enrichment/us/writer';

const LOW_DESC = 'Preferred qualifications\n5+ years of experience with Kubernetes';

function stored(over: Partial<StoredAttrs> = {}): StoredAttrs {
  return {
    inputHash: attrsInputHash('Engineer', LOW_DESC),
    version: ATTRS_RULES_VERSION,
    modelVersion: ATTRS_MODEL_VERSION,
    source: 'model',
    experienceMinYears: 6,
    clearanceRequired: false,
    evidence: { years: '6+ years building' },
    ...over,
  };
}

function job(id: string, over: Partial<PickedJob> = {}): PickedJob {
  return {
    id,
    title: 'Engineer',
    descriptionPlain: LOW_DESC,
    attrsConfidence: 'high',
    descHash: `content-${id}`,
    inputHash: attrsInputHash('Engineer', LOW_DESC),
    stored: stored(),
    ...over,
  };
}

const opts = { maxJobs: null, budgetMin: 10, dryRun: false, modelMaxCalls: 10 };

function harness(batch: PickedJob[], steps: EnrichmentStep[]) {
  const writes: AttributeWrite[] = [];
  const carried: Array<{ id: string; descHash: string }> = [];
  let served = false;
  return {
    writes,
    carried,
    deps: {
      pick: jest.fn().mockImplementation(async () => {
        if (served) return [];
        served = true;
        return batch;
      }),
      write: jest.fn().mockImplementation(async (_p: unknown, rows: AttributeWrite[]) => {
        writes.push(...rows);
        return rows.length;
      }),
      carry: jest.fn().mockImplementation(async (_p: unknown, rows: Array<{ id: string; descHash: string }>) => {
        carried.push(...rows);
        return rows.length;
      }),
      count: jest.fn().mockResolvedValue(0),
      steps,
      now: () => 1_000,
    },
  };
}

/** Fake model step: records the ids it would ask about (prior confidence low) and answers 3 years. */
function fakeModel(asked: string[]): EnrichmentStep {
  return {
    name: 'model',
    run: async (jobs, prior, ctx) => {
      const out = new Map<string, JobAttributes>();
      for (const j of jobs) {
        if (prior.get(j.id)?.confidence !== 'low') continue;
        asked.push(j.id);
        ctx?.modelTried.add(j.id);
        out.set(j.id, { experienceMinYears: 3, clearanceRequired: false, confidence: 'high', source: 'model', evidence: { years: 'x' } });
      }
      return out;
    },
  };
}

describe('BF-032: input hashes', () => {
  it('attribute hash covers title and description only and ignores whitespace', () => {
    expect(attrsInputHash('A', 'x  y')).toBe(attrsInputHash('A', 'x y'));
    expect(attrsInputHash('A', 'x y')).not.toBe(attrsInputHash('B', 'x y'));
    expect(attrsInputHash('A', 'x y')).not.toBe(attrsInputHash('A', 'x z'));
  });

  it('US hash also covers the location name and the workplace type', () => {
    expect(usInputHash('A', 'NYC', null, 'd')).not.toBe(usInputHash('A', 'Remote', null, 'd'));
    expect(usInputHash('A', null, null, 'd')).toBe(usInputHash('A', '', '', 'd'));
    expect(usInputHash('A', 'NYC', 'Onsite', 'd')).not.toBe(usInputHash('A', 'NYC', 'Remote', 'd'));
  });
});

describe('BF-032: canCarryForward', () => {
  it('carries when input and rules version are unchanged', () => {
    expect(canCarryForward(job('a'), true)).toBe(true);
  });
  it('does not carry when the description changed', () => {
    expect(canCarryForward(job('a', { inputHash: attrsInputHash('Engineer', 'new text') }), false)).toBe(false);
  });
  it('does not carry when the rules version is older', () => {
    expect(canCarryForward(job('a', { stored: stored({ version: ATTRS_RULES_VERSION - 1 }) }), false)).toBe(false);
  });
  it('does not carry a never-tried low row while the model is enabled, but does when it is off', () => {
    const low = job('a', { attrsConfidence: 'low', stored: stored({ source: 'rules', modelVersion: null }) });
    expect(canCarryForward(low, true)).toBe(false);
    expect(canCarryForward(low, false)).toBe(true);
  });
  it('does not carry when nothing is stored or the input hash is unknown', () => {
    expect(canCarryForward(job('a', { stored: undefined }), false)).toBe(false);
    expect(canCarryForward(job('a', { stored: stored({ inputHash: null }) }), false)).toBe(false);
  });
});

describe('BF-032: runEnrichment', () => {
  it('carries unchanged rows (only desc hash moves) and re-runs changed ones with their input hash', async () => {
    const changedHash = attrsInputHash('Engineer', 'Requirements\n5+ years of experience required');
    const h = harness(
      [
        job('same'),
        job('changed', { descriptionPlain: 'Requirements\n5+ years of experience required', inputHash: changedHash }),
      ],
      [createRulesStep()]
    );
    const res = await runEnrichment({} as PrismaClient, opts, h.deps);
    expect(h.carried).toEqual([{ id: 'same', descHash: 'content-same' }]);
    expect(h.writes.map((w) => w.id)).toEqual(['changed']);
    expect(h.writes[0]).toMatchObject({ inputHash: changedHash, keptModelVersion: null, modelTried: false });
    expect(h.writes[0].attrs.experienceMinYears).toBe(5);
    expect(res.carried).toBe(1);
  });

  it('a rules-only run after a rules bump keeps the stored model answer when the rules still give low', async () => {
    const h = harness([job('m', { stored: stored({ version: ATTRS_RULES_VERSION - 1 }) })], [createRulesStep()]);
    const res = await runEnrichment({} as PrismaClient, opts, h.deps);
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0].attrs).toMatchObject({ experienceMinYears: 6, source: 'model', confidence: 'high' });
    expect(h.writes[0]).toMatchObject({ modelTried: false, keptModelVersion: ATTRS_MODEL_VERSION });
    expect(res.modelKept).toBe(1);
  });

  it('the model is not asked again for a kept answer', async () => {
    const asked: string[] = [];
    const h = harness([job('m', { stored: stored({ version: ATTRS_RULES_VERSION - 1 }) })], [createRulesStep(), fakeModel(asked)]);
    await runEnrichment({} as PrismaClient, opts, h.deps);
    expect(asked).toEqual([]);
    expect(h.writes[0].attrs.experienceMinYears).toBe(6);
  });

  it('the rules answer wins when the rules now give high', async () => {
    const desc = 'Requirements\n5+ years of experience required';
    const h = harness(
      [job('m', { descriptionPlain: desc, inputHash: attrsInputHash('Engineer', desc), stored: stored({ version: ATTRS_RULES_VERSION - 1, inputHash: attrsInputHash('Engineer', desc) }) })],
      [createRulesStep()]
    );
    await runEnrichment({} as PrismaClient, opts, h.deps);
    expect(h.writes[0].attrs).toMatchObject({ experienceMinYears: 5, source: 'rules' });
    expect(h.writes[0].keptModelVersion).toBeNull();
  });

  it('a model answer is not kept when the description changed', async () => {
    const asked: string[] = [];
    const h = harness([job('m', { inputHash: attrsInputHash('Engineer', 'other') })], [createRulesStep(), fakeModel(asked)]);
    await runEnrichment({} as PrismaClient, opts, h.deps);
    expect(asked).toEqual(['m']);
    expect(h.writes[0]).toMatchObject({ modelTried: true });
  });

  it('a never-tried low row is still sent to the model', async () => {
    const asked: string[] = [];
    const h = harness(
      [job('low', { attrsConfidence: 'low', stored: stored({ source: 'rules', modelVersion: null }) })],
      [createRulesStep(), fakeModel(asked)]
    );
    await runEnrichment({} as PrismaClient, opts, h.deps);
    expect(asked).toEqual(['low']);
  });

  it('dry run counts carried rows but writes nothing', async () => {
    const h = harness([job('same')], [createRulesStep()]);
    const res = await runEnrichment({} as PrismaClient, { ...opts, dryRun: true }, h.deps);
    expect(res.carried).toBe(1);
    expect(h.deps.carry).not.toHaveBeenCalled();
    expect(h.deps.write).not.toHaveBeenCalled();
  });

  it('keepStoredModelAnswers marks rejected rows as tried (low answer kept) and ignores old-version rows', () => {
    const prior = new Map<string, JobAttributes>();
    const low: JobAttributes = { experienceMinYears: null, clearanceRequired: false, confidence: 'low', source: 'rules', evidence: {} };
    prior.set('r', low);
    prior.set('o', low);
    const kept = new Map<string, number>();
    const n = keepStoredModelAnswers(
      [job('r', { stored: stored({ source: 'rules' }) }), job('o', { stored: stored({ modelVersion: ATTRS_MODEL_VERSION - 1 }) })],
      prior,
      kept
    );
    expect(n).toBe(0);
    expect([...kept.entries()]).toEqual([['r', ATTRS_MODEL_VERSION]]);
    expect(prior.get('r')).toBe(low);
  });

  it('after a rules bump, a row the model tried and rejected is not re-asked and keeps its tried marker', async () => {
    const asked: string[] = [];
    const rejected = job('rej', {
      attrsConfidence: 'low',
      stored: stored({ version: ATTRS_RULES_VERSION - 1, source: 'rules', experienceMinYears: null, evidence: {} }),
    });
    const h = harness([rejected], [createRulesStep(), fakeModel(asked)]);
    const res = await runEnrichment({} as PrismaClient, opts, h.deps);
    expect(asked).toEqual([]);
    expect(h.writes[0]).toMatchObject({ modelTried: false, keptModelVersion: ATTRS_MODEL_VERSION });
    expect(h.writes[0].attrs).toMatchObject({ confidence: 'low', source: 'rules' });
    expect(res.modelKept).toBe(0);
  });

  it('carried counts the rows the guarded UPDATE changed', async () => {
    const h = harness([job('a'), job('b')], [createRulesStep()]);
    h.deps.carry.mockResolvedValueOnce(1);
    const res = await runEnrichment({} as PrismaClient, opts, h.deps);
    expect(res.carried).toBe(1);
  });
});

describe('BF-032: US carry-forward', () => {
  const desc = 'We build things.';
  function usJob(id: string, over: Partial<UsPickedJob> = {}): UsPickedJob {
    const inputHash = usInputHash('Engineer', 'Somewhere', null, desc);
    return {
      id,
      title: 'Engineer',
      descHash: `content-${id}`,
      workplaceType: null,
      locationName: 'Somewhere',
      descriptionPlain: desc,
      inputHash,
      storedInputHash: inputHash,
      storedSource: 'model',
      ...over,
    };
  }

  it('canCarryUsVerdict only for unchanged model verdicts', () => {
    expect(canCarryUsVerdict(usJob('a'))).toBe(true);
    expect(canCarryUsVerdict(usJob('a', { storedSource: 'rules' }))).toBe(false);
    expect(canCarryUsVerdict(usJob('a', { storedInputHash: 'other' }))).toBe(false);
    expect(canCarryUsVerdict(usJob('a', { inputHash: undefined, storedInputHash: undefined }))).toBe(false);
  });

  it('runUsEnrichment carries unchanged model verdicts and writes rules verdicts with their input hash', async () => {
    let served = false;
    const writes: UsEligibilityWrite[] = [];
    const carry = jest.fn().mockResolvedValue(1);
    const rulesJob = usJob('r', { descriptionPlain: 'Must be located in the United States.', storedSource: null, storedInputHash: null });
    const res = await runUsEnrichment(
      {} as PrismaClient,
      { maxJobs: null, budgetMin: 10, dryRun: false, modelMaxCalls: 0 },
      {
        pick: jest.fn().mockImplementation(async () => {
          if (served) return [];
          served = true;
          return [usJob('m'), rulesJob];
        }),
        write: jest.fn().mockImplementation(async (_p: unknown, rows: UsEligibilityWrite[]) => {
          writes.push(...rows);
          return rows.length;
        }),
        carry,
        count: jest.fn().mockResolvedValue(0),
        modelStep: null,
        now: () => 1_000,
      }
    );
    expect(res.carried).toBe(1);
    expect(carry).toHaveBeenCalledWith(expect.anything(), [{ id: 'm', descHash: 'content-m' }]);
    expect(writes.map((w) => w.id)).toEqual(['r']);
    expect(writes[0].inputHash).toBe(rulesJob.inputHash);
  });
});
