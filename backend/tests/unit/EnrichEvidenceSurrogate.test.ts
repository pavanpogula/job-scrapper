/**
 * @file EnrichEvidenceSurrogate.test.ts
 * @summary Regression: lone UTF-16 surrogates in evidence must never reach Postgres jsonb (BF-028)
 * @tags unit, enrichment, writer, rules, unicode, BF-028
 */

import { PrismaClient } from '@prisma/client';
import { extractMinYears } from '../../src/enrichment/rules/years';
import { writeAttributes, AttributeWrite } from '../../src/enrichment/writer';

/** True when the string holds a high or low surrogate without its partner. */
function hasLoneSurrogate(s: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
}

/** Builds a mock Prisma whose tagged $executeRaw captures every interpolated value. */
function captureClient(): { prisma: PrismaClient; values: unknown[][] } {
  const values: unknown[][] = [];
  const prisma = {
    $executeRaw: jest.fn((_strings: TemplateStringsArray, ...v: unknown[]) => {
      values.push(v);
      return Promise.resolve(1);
    }),
  } as unknown as PrismaClient;
  return { prisma, values };
}

describe('BF-028 evidence surrogate safety', () => {
  const row = (years: string): AttributeWrite => ({
    id: 'job-1',
    descHash: 'h',
    modelTried: false,
    attrs: {
      experienceMinYears: 5,
      clearanceRequired: false,
      confidence: 'high',
      source: 'rules',
      evidence: { years },
    },
  });

  it('writer strips a lone high surrogate before serializing evidence', async () => {
    const { prisma, values } = captureClient();
    await writeAttributes(prisma, [row('5+ years of experience ' + '\uD83D')]);
    const evidence = values[0].find(
      (v) => Array.isArray(v) && typeof v[0] === 'string' && v[0].startsWith('{')
    ) as string[];
    expect(evidence).toBeDefined();
    const text = evidence[0];
    expect(text).not.toMatch(/\\ud[89ab][0-9a-f]{2}/i);
    expect(JSON.parse(text).years).toBe('5+ years of experience ');
  });

  it('writer keeps valid surrogate pairs (emoji) intact', async () => {
    const { prisma, values } = captureClient();
    await writeAttributes(prisma, [row('5+ years 😀 building')]);
    const evidence = values[0].find(
      (v) => Array.isArray(v) && typeof v[0] === 'string' && v[0].startsWith('{')
    ) as string[];
    expect(JSON.parse(evidence[0]).years).toBe('5+ years 😀 building');
  });

  it('rules evidence slice at the 160-char cut never leaves a lone surrogate once written', async () => {
    // Emoji placed so the 160-char window ends in the middle of the pair.
    const filler = 'x'.repeat(150);
    const line = `${filler} 5+ years of experience ${'😀'.repeat(20)} required`;
    for (let pad = 0; pad < 4; pad++) {
      const text = `${'y'.repeat(pad)}${line}`;
      const { evidence } = extractMinYears(text);
      const { prisma, values } = captureClient();
      await writeAttributes(prisma, [row(evidence ?? '')]);
      const written = values[0].find(
        (v) => Array.isArray(v) && typeof v[0] === 'string' && v[0].startsWith('{')
      ) as string[];
      const parsed = JSON.parse(written[0]);
      expect(hasLoneSurrogate(parsed.years ?? '')).toBe(false);
      expect(written[0]).not.toMatch(/\\ud[89ab][0-9a-f]{2}/i);
    }
  });
});
