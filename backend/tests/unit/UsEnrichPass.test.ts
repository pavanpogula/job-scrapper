/**
 * @file Unit tests for US-eligibility pass, writer, reports, and CLI args
 * @summary Covers rules-first routing, validated/downgraded/failed model handling, dry-run, budget/maxJobs caps, seeded 20-row evidence sample, surrogate stripping, and CLI parsing (L4)
 * @tags test, unit, enrichment, us-eligibility, runner, writer, report, cli, L4
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { GenerateJsonOptions } from '../../src/enrichment/model/GeminiClient';
import { ModelCallError } from '../../src/enrichment/model/ModelClient';
import type { UsPickedJob } from '../../src/enrichment/us/picker';
import { countPendingUs, pickJobsForUs } from '../../src/enrichment/us/picker';
import {
  estimateUsCostUsd,
  formatUsEnrichSummary,
  UsEnrichReport,
  writeUsEnrichReport,
} from '../../src/enrichment/us/report';
import { runUsEnrichment, US_ENRICH_BATCH_SIZE } from '../../src/enrichment/us/run';
import { parseUsEnrichArgs } from '../../src/enrichment/us/UsEnrichCli';
import { UsJsonClient, UsModelStep } from '../../src/enrichment/us/usModelStep';
import { UsEligibilityWrite, writeUsEligibility } from '../../src/enrichment/us/writer';

function makeJob(
  id: string,
  descriptionPlain: string,
  opts?: { title?: string; locationName?: string | null; workplaceType?: string | null }
): UsPickedJob {
  return {
    id,
    title: opts?.title ?? `Engineer ${id}`,
    descHash: `hash-${id}`,
    workplaceType: opts?.workplaceType ?? 'Remote',
    locationName: opts?.locationName === undefined ? 'Remote' : opts.locationName,
    descriptionPlain,
  };
}

describe('UsEnrichPass unit (L4)', () => {
  it('writes rules-decided rows without calling model, writes good/downgraded model rows, and leaves failed/capped rows pending', async () => {
    const jobs: UsPickedJob[] = [
      makeJob('j1', 'Candidates must reside in the U.S.'),
      makeJob('j2', 'Open to engineers working remotely across the United States.', {
        locationName: 'Remote (U.S.)',
      }),
      makeJob('j3', 'We hire worldwide across every country.', { locationName: 'Global' }),
      makeJob('j4', 'Remote role supporting customers.', { locationName: 'Remote' }),
      makeJob('j5', 'Work with cloud infrastructure.', { locationName: 'Distributed' }),
      makeJob('j6', 'This should stay uncalled due to cap.', { locationName: 'Anywhere' }),
    ];

    let pickBatch = 0;
    const pick = jest.fn(async () => {
      pickBatch += 1;
      return pickBatch === 1 ? jobs : [];
    });

    const writtenBatches: UsEligibilityWrite[][] = [];
    const write = jest.fn(async (_prisma: PrismaClient, rows: UsEligibilityWrite[]) => {
      writtenBatches.push(rows);
      return rows.length;
    });

    const count = jest.fn(async () => 2);

    const modelCallsSeen: string[] = [];
    const fakeClient: UsJsonClient = {
      async generateJson<T>(opts: GenerateJsonOptions<T>): Promise<T> {
        modelCallsSeen.push(opts.userPrompt);
        const callIndex = modelCallsSeen.length;
        if (callIndex === 1) {
          // j3: valid worldwide quote
          return opts.parse(
            JSON.stringify({ verdict: 'worldwide', evidence: 'We hire worldwide across every country.' }),
            1
          );
        }
        if (callIndex === 2) {
          // j4: hallucinated quote -> downgraded unclear (written)
          return opts.parse(
            JSON.stringify({ verdict: 'us', evidence: 'Must reside in US only (hallucinated)' }),
            1
          );
        }
        // j5: network error -> not written (stays pending)
        throw new ModelCallError('network', undefined, 2);
      },
    };

    const modelStep = new UsModelStep({
      client: fakeClient,
      maxCalls: 3,
      usage: () => ({ calls: 2, promptTokens: 1000, outputTokens: 200 }),
    });

    const result = await runUsEnrichment(
      {} as PrismaClient,
      {
        maxJobs: null,
        budgetMin: 10,
        dryRun: false,
        modelMaxCalls: 3,
        batchSize: 50,
        runId: 'test-run-1',
      },
      { pick, write, count, modelStep, now: () => 1_000 }
    );

    expect(US_ENRICH_BATCH_SIZE).toBe(500);
    expect(modelCallsSeen).toHaveLength(3); // j1 & j2 handled by rules; j6 capped after 3 calls

    const allWritten = writtenBatches.flat();
    expect(allWritten.map((r) => r.id)).toEqual(['j1', 'j2', 'j3', 'j4']);
    expect(allWritten[0]).toMatchObject({
      id: 'j1',
      eligible: true,
      confidence: 'high',
      source: 'rules',
    });
    expect(allWritten[1]).toMatchObject({
      id: 'j2',
      eligible: true,
      confidence: 'high',
      source: 'rules',
    });
    expect(allWritten[2]).toMatchObject({
      id: 'j3',
      eligible: true,
      confidence: 'low',
      source: 'model',
    });
    expect(allWritten[3]).toMatchObject({
      id: 'j4',
      eligible: null,
      confidence: 'low',
      source: 'model',
      evidence: null,
    });

    expect(result).toMatchObject({
      picked: 6,
      rulesUs: 2,
      modelCalls: 3,
      verdicts: { us: 2, worldwide: 1, not_us: 0, unclear: 1 },
      downgraded: 1,
      modelErrors: 1,
      modelTokensIn: 1000,
      modelTokensOut: 200,
      written: 4,
      remaining: 2,
      stoppedBy: 'done',
      modelStoppedBy: 'maxCalls',
    });
  });

  it('writes nothing in --dry-run and still reports remaining count and evidence sample', async () => {
    let batchCount = 0;
    const pick = jest.fn(async () => {
      batchCount += 1;
      return batchCount === 1
        ? [makeJob('d1', 'Applicants must be located in the United States.')]
        : [];
    });
    const write = jest.fn(async () => 0);
    const count = jest.fn(async () => 1);

    const res = await runUsEnrichment(
      {} as PrismaClient,
      { maxJobs: null, budgetMin: 10, dryRun: true, modelMaxCalls: 0 },
      { pick, write, count, modelStep: null, now: () => 500 }
    );

    expect(write).not.toHaveBeenCalled();
    expect(res.written).toBe(0);
    expect(res.rulesUs).toBe(1);
    expect(res.remaining).toBe(1);
    expect(res.modelStoppedBy).toBeNull();
    expect(res.sample).toHaveLength(1);
    expect(res.sample[0]).toEqual({
      locationName: 'Remote',
      verdict: 'us',
      source: 'rules',
      evidence: 'Applicants must be located in the United States.',
    });
  });

  it('stops on wall-clock budget and respects maxJobs cap', async () => {
    let clock = 0;
    const pick = jest.fn(async (_prisma: PrismaClient, { limit }: { limit: number }) => [
      makeJob(`b-${limit}`, 'Remote - US'),
    ]);
    const write = jest.fn(async (_prisma: PrismaClient, rows: UsEligibilityWrite[]) => rows.length);
    const count = jest.fn(async () => 10);

    const budgetRes = await runUsEnrichment(
      {} as PrismaClient,
      { maxJobs: null, budgetMin: 1, dryRun: false, modelMaxCalls: 0 },
      {
        pick,
        write,
        count,
        modelStep: null,
        now: () => {
          const cur = clock;
          clock += 35_000;
          return cur;
        },
      }
    );
    expect(budgetRes.stoppedBy).toBe('budget');
    expect(budgetRes.picked).toBe(1);

    let cappedPick = 0;
    const maxRes = await runUsEnrichment(
      {} as PrismaClient,
      { maxJobs: 2, budgetMin: 10, dryRun: false, modelMaxCalls: 0, batchSize: 1 },
      {
        pick: jest.fn(async () => {
          cappedPick += 1;
          return [makeJob(`m-${cappedPick}`, 'Remote - US')];
        }),
        write,
        count,
        modelStep: null,
        now: () => 0,
      }
    );
    expect(maxRes.stoppedBy).toBe('maxJobs');
    expect(maxRes.picked).toBe(2);
  });

  it('caps reservoir sample at 20 rows deterministically by runId, preserves evidence up to 240 chars, and omits PII/ids', async () => {
    const longQuote = `You must be located in the United States ${'a'.repeat(180)}.`;
    const batch = Array.from({ length: 30 }, (_, idx) =>
      makeJob(`secret-job-id-${idx}`, longQuote, {
        title: `Secret Title ${idx}`,
        locationName: `Loc ${idx % 5}`,
      })
    );
    let once = false;
    const resA = await runUsEnrichment(
      {} as PrismaClient,
      { maxJobs: null, budgetMin: 10, dryRun: true, modelMaxCalls: 0, runId: 'seeded-1' },
      {
        pick: async () => {
          if (once) return [];
          once = true;
          return batch;
        },
        write: async () => 0,
        count: async () => 0,
        modelStep: null,
        now: () => 0,
      }
    );

    expect(resA.sample).toHaveLength(20);
    for (const row of resA.sample) {
      expect(Object.keys(row).sort()).toEqual(['evidence', 'locationName', 'source', 'verdict']);
      expect(row.evidence?.length).toBeGreaterThan(120);
      expect(row.evidence?.length).toBeLessThanOrEqual(240);
      expect(JSON.stringify(row)).not.toContain('secret-job-id');
      expect(JSON.stringify(row)).not.toContain('Secret Title');
    }
  });

  it('tracks downgrade reason counts across all categories and caps downgradeSamples at 10 rows (240 chars)', async () => {
    const verbatim260 = `Supporting sentence for distributed remote team without cue word ${'x'.repeat(200)}.`;
    const jobs: UsPickedJob[] = [
      // 1. evidence_missing (null)
      makeJob('dm-1', 'Work on core systems.'),
      // 2. evidence_missing (whitespace)
      makeJob('dm-2', 'Build frontend libraries.'),
      // 3. not_verbatim
      makeJob('nv-1', 'Actual posting text about backend APIs.'),
      // 4. no_us_cue (verdict 'us', verbatim text, >= 6 chars, only timezone/pronoun)
      makeJob('nc-1', 'Join us to support EST business hours.'),
      // 5. other (short < 6 chars)
      makeJob('ot-1', 'Build things in US.'),
      // 6. other (worldwide missing worldwide cue)
      makeJob('ot-2', verbatim260),
      // 7-18: 12 extra downgrades to verify 10-row sample cap
      ...Array.from({ length: 12 }, (_, idx) =>
        makeJob(`extra-${idx}`, `Join us during Eastern hours ${idx}.`)
      ),
    ];

    const answers = new Map<string, { verdict: string; evidence: string | null }>([
      ['Role dm-1', { verdict: 'us', evidence: null }],
      ['Role dm-2', { verdict: 'not_us', evidence: '   ' }],
      ['Role nv-1', { verdict: 'us', evidence: 'Must reside in United States (fabricated)' }],
      ['Role nc-1', { verdict: 'us', evidence: 'Join us to support EST business hours.' }],
      ['Role ot-1', { verdict: 'us', evidence: 'US' }],
      ['Role ot-2', { verdict: 'worldwide', evidence: verbatim260.slice(0, 260) }],
    ]);

    let batchDone = false;
    const fakeClient: UsJsonClient = {
      async generateJson<T>(opts: GenerateJsonOptions<T>): Promise<T> {
        const titleLine = opts.userPrompt.split('\n')[0].replace('Job title: ', '');
        const key = titleLine.replace('Engineer ', 'Role ');
        const ans = answers.get(key) ?? {
          verdict: 'us',
          evidence: 'Join us during Eastern hours 0.',
        };
        if (titleLine.startsWith('Engineer extra-')) {
          const suffix = titleLine.slice('Engineer '.length);
          return opts.parse(
            JSON.stringify({ verdict: 'us', evidence: `Join us during Eastern hours ${suffix.slice('extra-'.length)}.` }),
            1
          );
        }
        return opts.parse(JSON.stringify(ans), 1);
      },
    };

    const modelStep = new UsModelStep({ client: fakeClient, maxCalls: 50 });
    const res = await runUsEnrichment(
      {} as PrismaClient,
      { maxJobs: null, budgetMin: 10, dryRun: true, modelMaxCalls: 50, runId: 'dg-seed' },
      {
        pick: async () => {
          if (batchDone) return [];
          batchDone = true;
          return jobs;
        },
        write: async () => 0,
        count: async () => 0,
        modelStep,
        now: () => 0,
      }
    );

    expect(res.downgraded).toBe(18);
    expect(res.downgradeReasons).toEqual({
      evidence_missing: 2,
      not_verbatim: 1,
      no_us_cue: 13,
      other: 2,
    });
    expect(res.downgradeSamples).toHaveLength(10);
    for (const row of res.downgradeSamples) {
      expect(Object.keys(row).sort()).toEqual(['modelEvidence', 'modelVerdict', 'reason']);
      if (row.modelEvidence !== null) {
        expect(row.modelEvidence.length).toBeLessThanOrEqual(240);
      }
    }
    expect(res.usDowngradeSamples).toHaveLength(16);
    expect(res.usDowngradeSamples.every((r) => r.modelVerdict === 'us')).toBe(true);
  });

  it('caps usDowngradeSamples at 20 US-only rows (240 chars) while keeping all-verdict downgradeSamples at 10', async () => {
    const longUsEvidence = `Join us to support customers across Eastern hours ${'u'.repeat(220)}.`;
    const jobs: UsPickedJob[] = [
      ...Array.from({ length: 24 }, (_, idx) =>
        makeJob(`us-dg-${idx}`, idx === 0 ? longUsEvidence : `Join us on product team ${idx}.`)
      ),
      makeJob('nonus-1', 'Work globally across teams.'),
      makeJob('nonus-2', 'Remote collaboration across timezones.'),
    ];

    let pickedOnce = false;
    const fakeClient: UsJsonClient = {
      async generateJson<T>(opts: GenerateJsonOptions<T>): Promise<T> {
        const titleLine = opts.userPrompt.split('\n')[0].replace('Job title: ', '');
        if (titleLine === 'Engineer us-dg-0') {
          return opts.parse(JSON.stringify({ verdict: 'us', evidence: longUsEvidence.slice(0, 260) }), 1);
        }
        if (titleLine.startsWith('Engineer us-dg-')) {
          const idx = titleLine.slice('Engineer us-dg-'.length);
          return opts.parse(JSON.stringify({ verdict: 'us', evidence: `Join us on product team ${idx}.` }), 1);
        }
        if (titleLine === 'Engineer nonus-1') {
          return opts.parse(JSON.stringify({ verdict: 'worldwide', evidence: 'Work globally across teams.' }), 1);
        }
        return opts.parse(JSON.stringify({ verdict: 'not_us', evidence: 'Remote collaboration across timezones.' }), 1);
      },
    };

    const modelStep = new UsModelStep({ client: fakeClient, maxCalls: 40 });
    const res = await runUsEnrichment(
      {} as PrismaClient,
      { maxJobs: null, budgetMin: 10, dryRun: true, modelMaxCalls: 40, runId: 'us-dg-cap' },
      {
        pick: async () => {
          if (pickedOnce) return [];
          pickedOnce = true;
          return jobs;
        },
        write: async () => 0,
        count: async () => 0,
        modelStep,
        now: () => 0,
      }
    );

    expect(res.downgraded).toBe(25); // 24 'us' + 1 'not_us'; nonus-1 ('worldwide' + 'globally') is valid
    expect(res.downgradeSamples).toHaveLength(10);
    expect(res.usDowngradeSamples).toHaveLength(20);
    for (const row of res.usDowngradeSamples) {
      expect(row.modelVerdict).toBe('us');
      if (row.modelEvidence !== null) {
        expect(row.modelEvidence.length).toBeLessThanOrEqual(240);
      }
    }
  });

  it('forwards reprocessModel flag from runUsEnrichment to picker', async () => {
    const pick = jest.fn(async () => []);
    const count = jest.fn(async () => 0);

    await runUsEnrichment(
      {} as PrismaClient,
      { maxJobs: null, budgetMin: 10, dryRun: true, modelMaxCalls: 0, reprocessModel: true },
      { pick, write: async () => 0, count, modelStep: null, now: () => 0 }
    );

    expect(pick).toHaveBeenCalledWith(expect.anything(), {
      limit: US_ENRICH_BATCH_SIZE,
      afterId: undefined,
      reprocessModel: true,
    });
  });
});

describe('UsEnrich report, writer, and CLI args (L4)', () => {
  it('writes output/latest-enrich-us.json + monthly archive without touching other latest reports, and formats summary with model: off and cost estimate', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'us-enrich-report-'));
    try {
      const report: UsEnrichReport = {
        schemaVersion: 'enrich-us-1',
        run: {
          runId: 'enrich-us-test',
          startedAt: '2026-12-04T10:00:00.000Z',
          finishedAt: '2026-12-04T10:01:00.000Z',
          dryRun: false,
          modelEnabled: false,
          flags: { maxJobs: 20000, budgetMin: 10, modelMaxCalls: 300 },
        },
        counts: {
          picked: 12,
          rulesUs: 5,
          modelCalls: 0,
          verdicts: { us: 5, worldwide: 0, not_us: 0, unclear: 0 },
          downgraded: 0,
          modelErrors: 0,
          modelTokensIn: 500_000,
          modelTokensOut: 100_000,
          estimatedCostUsd: estimateUsCostUsd(500_000, 100_000),
          written: 5,
          remaining: 7,
          durationMs: 60_000,
          stoppedBy: 'done',
          modelStoppedBy: null,
        },
        sample: [
          {
            locationName: 'Remote | Global',
            verdict: 'us',
            source: 'rules',
            evidence: 'Remote - US',
          },
        ],
      };

      const { reportPath, latestPath } = writeUsEnrichReport(report, tmpDir);
      expect(reportPath).toBe(path.join(tmpDir, 'reports', '2026-12', 'enrich-us-enrich-us-test.json'));
      expect(latestPath).toBe(path.join(tmpDir, 'latest-enrich-us.json'));
      expect(fs.existsSync(reportPath)).toBe(true);
      expect(fs.existsSync(latestPath)).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, 'latest-enrich.json'))).toBe(false);
      expect(fs.existsSync(path.join(tmpDir, 'latest-error-report.json'))).toBe(false);

      const md = formatUsEnrichSummary(report);
      expect(md).toContain('US eligibility enrichment');
      expect(md).toContain('model: off');
      expect(md).toContain('estimate');
      expect(md).toContain('0.0900'); // 500k*0.10/1e6 + 100k*0.40/1e6 = 0.05 + 0.04 = 0.09
      expect(md).toContain('Remote \\| Global');
      expect(md).toContain('**Remote - US**');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('formats downgrade reasons table, 240-char downgrade examples, 240-char evidence sample, and bolds only rules cues', () => {
    const longRuleEvidence = `Candidates must reside in the U.S. ${'b'.repeat(230)}`;
    const longModelDowngrade = `Join us to support global customers | team ${'c'.repeat(230)}`;
    const report: UsEnrichReport = {
      schemaVersion: 'enrich-us-1',
      run: {
        runId: 'enrich-us-dg-format',
        startedAt: '2026-12-04T10:00:00.000Z',
        finishedAt: '2026-12-04T10:01:00.000Z',
        dryRun: true,
        modelEnabled: true,
        flags: { maxJobs: null, budgetMin: 15, modelMaxCalls: 200 },
      },
      counts: {
        picked: 20,
        rulesUs: 2,
        modelCalls: 18,
        verdicts: { us: 3, worldwide: 1, not_us: 1, unclear: 15 },
        downgraded: 7,
        modelErrors: 0,
        modelTokensIn: 1000,
        modelTokensOut: 200,
        estimatedCostUsd: 0.0002,
        written: 0,
        remaining: 0,
        durationMs: 5000,
        stoppedBy: 'done',
        modelStoppedBy: 'done',
      },
      downgradeReasons: {
        evidence_missing: 1,
        not_verbatim: 2,
        no_us_cue: 3,
        other: 1,
      },
      downgradeSamples: [
        {
          modelVerdict: 'us',
          modelEvidence: longModelDowngrade,
          reason: 'no_us_cue',
        },
        {
          modelVerdict: 'not_us',
          modelEvidence: null,
          reason: 'evidence_missing',
        },
      ],
      usDowngradeSamples: [
        {
          modelVerdict: 'us',
          modelEvidence: longModelDowngrade,
          reason: 'no_us_cue',
        },
      ],
      sample: [
        {
          locationName: 'Remote',
          verdict: 'us',
          source: 'rules',
          evidence: longRuleEvidence,
        },
        {
          locationName: 'Remote',
          verdict: 'us',
          source: 'model',
          evidence: 'Model must reside in the U.S. verbatim quote.',
        },
      ],
    };

    const md = formatUsEnrichSummary(report);
    expect(md).toContain('#### Downgrade reasons');
    expect(md).toContain('| Evidence missing | 1 |');
    expect(md).toContain('| Evidence not found verbatim in text | 2 |');
    expect(md).toContain('| Evidence has no US cue | 3 |');
    expect(md).toContain('| Other | 1 |');

    expect(md).toContain('#### Downgrade examples (2 rows)');
    expect(md).toContain(`| us | Evidence has no US cue | ${longModelDowngrade.slice(0, 240).replace('|', '\\|')} |`);
    expect(md).toContain('| not_us | Evidence missing | — |');
    expect(md).toContain('#### US-verdict downgrades (1 rows)');

    // Rules evidence sample row: clipped to 240 chars and cue bolded in ** **
    expect(md).toContain(`Candidates **must reside in the U.S.** ${'b'.repeat(205)}`);
    expect(md).not.toContain('b'.repeat(210));
    // Model evidence sample row: NOT wrapped in ** **
    expect(md).toContain('| Remote | us | model | Model must reside in the U.S. verbatim quote. |');
  });

  it('strips lone UTF-16 surrogates in writeUsEligibility and short-circuits empty writes', async () => {
    const execMock = jest.fn(async () => 1);
    const fakePrisma = { $executeRaw: execMock } as unknown as PrismaClient;

    expect(await writeUsEligibility(fakePrisma, [])).toBe(0);
    expect(execMock).not.toHaveBeenCalled();

    const dirty = 'Open in US \uD83D end';
    const validPair = 'Remote US \uD83D\uDE80';
    const count = await writeUsEligibility(fakePrisma, [
      {
        id: 'u1',
        eligible: true,
        confidence: 'high',
        source: 'rules',
        evidence: dirty,
        descHash: 'h1',
      },
      {
        id: 'u2',
        eligible: null,
        confidence: 'low',
        source: 'model',
        evidence: validPair,
        descHash: 'h2',
      },
    ]);

    expect(count).toBe(1);
    expect(execMock).toHaveBeenCalledTimes(1);
    const serializedArgs = JSON.stringify(execMock.mock.calls[0]);
    expect(serializedArgs).toContain('Open in US  end');
    expect(serializedArgs).toContain(validPair);
  });

  it('includes usSource = model in pickJobsForUs SQL only when reprocessModel is true and keeps countPendingUs unchanged', async () => {
    const prismaObj = Prisma as unknown as Record<string, unknown>;
    const prevSql = prismaObj.sql;
    prismaObj.sql = (strings: TemplateStringsArray, ...values: unknown[]) => ({
      strings: [...strings],
      values,
    });

    try {
      const queryRaw = jest.fn(async () => []);
      const fakePrisma = { $queryRaw: queryRaw } as unknown as PrismaClient;

      await pickJobsForUs(fakePrisma, { limit: 10 });
      await pickJobsForUs(fakePrisma, { limit: 10, reprocessModel: true });
      await countPendingUs(fakePrisma);

      expect(queryRaw).toHaveBeenCalledTimes(3);
      const defaultSql = JSON.stringify(queryRaw.mock.calls[0]);
      const reprocessSql = JSON.stringify(queryRaw.mock.calls[1]);
      const countSql = JSON.stringify(queryRaw.mock.calls[2]);

      expect(defaultSql).toContain('isListed');
      expect(defaultSql).not.toContain('usSource');
      expect(reprocessSql).toContain('usSource');
      expect(reprocessSql).toContain('model');
      expect(reprocessSql).toContain('active');
      expect(reprocessSql).toContain('country');
      expect(countSql).not.toContain('usSource');
    } finally {
      if (prevSql === undefined) {
        delete prismaObj.sql;
      } else {
        prismaObj.sql = prevSql;
      }
    }
  });

  it('parses and strictly validates enrich:us CLI flags', () => {
    expect(parseUsEnrichArgs([])).toEqual({
      maxJobs: 20000,
      budgetMin: 10,
      dryRun: false,
      modelMaxCalls: 300,
      reprocessModel: false,
    });
    expect(
      parseUsEnrichArgs([
        '--all',
        '--budget-min=120',
        '--model-max-calls=3000',
        '--dry-run',
        '--reprocess-model',
      ])
    ).toEqual({
      maxJobs: null,
      budgetMin: 120,
      dryRun: true,
      modelMaxCalls: 3000,
      reprocessModel: true,
    });

    expect(() => parseUsEnrichArgs(['--all', '--max-jobs=10'])).toThrow(/cannot be combined/);
    expect(() => parseUsEnrichArgs(['--budget-min=131'])).toThrow(/1..130/);
    expect(() => parseUsEnrichArgs(['--budget-min=10.5'])).toThrow(/Invalid integer/);
    expect(() => parseUsEnrichArgs(['--model-max-calls=100001'])).toThrow(/0..100000/);
    expect(() => parseUsEnrichArgs(['--bogus'])).toThrow(/Unknown argument/);
  });
});
