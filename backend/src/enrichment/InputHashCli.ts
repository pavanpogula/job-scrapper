/**
 * @file InputHashCli.ts
 * @summary One-off backfill of attrsInputHash / usInputHash for rows the model answered or tried whose desc hash still equals contentHash (BF-032)
 * @tags enrichment, cli, backfill, sql, BF-032
 */

import { Prisma, PrismaClient } from '@prisma/client';
import * as dotenv from 'dotenv';
import { attrsInputHash, getDescriptionText, usInputHash } from './text';

export interface InputHashArgs {
  maxRows: number | null;
  dryRun: boolean;
  batchSize: number;
}

export interface InputHashResult {
  scanned: number;
  attrsFilled: number;
  usFilled: number;
}

interface BackfillRow {
  id: string;
  title: string;
  contentHash: string;
  locationName: string | null;
  workplaceType: string | null;
  needsAttrs: boolean;
  needsUs: boolean;
  metadata: unknown;
}

/**
 * @summary Parses --max-rows=N, --batch-size=N and --dry-run; rejects unknown flags
 * @tags enrichment, cli, BF-032
 */
export function parseInputHashArgs(argv: string[]): InputHashArgs {
  let maxRows: number | null = null;
  let dryRun = false;
  let batchSize = 500;
  const int = (raw: string, flag: string): number => {
    if (!/^\d+$/.test(raw) || Number(raw) < 1) {
      throw new Error(`${flag} must be a positive integer, got "${raw}"`);
    }
    return Number(raw);
  };
  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg.startsWith('--max-rows=')) {
      maxRows = int(arg.slice('--max-rows='.length), '--max-rows');
    } else if (arg.startsWith('--batch-size=')) {
      batchSize = Math.min(2000, int(arg.slice('--batch-size='.length), '--batch-size'));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { maxRows, dryRun, batchSize };
}

/**
 * @summary Rows the model answered or tried (attributes: attrsModelVersion set; US: usSource model) whose stored desc hash equals contentHash and whose input hash is still empty
 * @tags enrichment, sql, BF-032
 */
function backfillWhere(): Prisma.Sql {
  return Prisma.sql`
    (j."attrsModelVersion" IS NOT NULL AND j."attrsDescHash" = j."contentHash" AND j."attrsInputHash" IS NULL)
    OR (j."usSource" = 'model' AND j."usDescHash" = j."contentHash" AND j."usInputHash" IS NULL)
  `;
}

/**
 * @summary Keyset-paginated backfill: computes input hashes from the same text the steps read and writes them with raw SQL guarded by contentHash
 * @tags enrichment, backfill, sql, BF-032
 */
export async function runInputHashBackfill(
  prisma: PrismaClient,
  args: InputHashArgs
): Promise<InputHashResult> {
  const result: InputHashResult = { scanned: 0, attrsFilled: 0, usFilled: 0 };
  let afterId = '';
  for (;;) {
    const limit =
      args.maxRows === null ? args.batchSize : Math.min(args.batchSize, args.maxRows - result.scanned);
    if (limit <= 0) {
      break;
    }
    const rows = await prisma.$queryRaw<BackfillRow[]>`
      SELECT j."id", j."title", j."contentHash", j."workplaceType", l."name" AS "locationName",
             (j."attrsModelVersion" IS NOT NULL AND j."attrsDescHash" = j."contentHash" AND j."attrsInputHash" IS NULL) AS "needsAttrs",
             (j."usSource" = 'model' AND j."usDescHash" = j."contentHash" AND j."usInputHash" IS NULL) AS "needsUs",
             CASE WHEN COALESCE(btrim(j."metadata"->>'descriptionPlain'), '') <> ''
                  THEN jsonb_build_object('descriptionPlain', j."metadata"->'descriptionPlain')
                  ELSE jsonb_build_object('descriptionHtml',  j."metadata"->'descriptionHtml')
             END AS "metadata"
      FROM "Job" j
      LEFT JOIN "Location" l ON l."id" = j."locationId"
      WHERE j."id" > ${afterId} AND (${backfillWhere()})
      ORDER BY j."id" ASC
      LIMIT ${limit}
    `;
    if (rows.length === 0) {
      break;
    }
    result.scanned += rows.length;

    const ids: string[] = [];
    const contentHashes: string[] = [];
    // '' sentinel instead of null (Prisma raw-array type inference, 22P03)
    const attrsHashes: string[] = [];
    const usHashes: string[] = [];
    for (const row of rows) {
      const desc = getDescriptionText(row.metadata);
      ids.push(row.id);
      contentHashes.push(row.contentHash);
      attrsHashes.push(row.needsAttrs ? attrsInputHash(row.title, desc) : '');
      usHashes.push(row.needsUs ? usInputHash(row.title, row.locationName, row.workplaceType, desc) : '');
    }
    result.attrsFilled += attrsHashes.filter((h) => h !== '').length;
    result.usFilled += usHashes.filter((h) => h !== '').length;

    if (!args.dryRun) {
      await prisma.$executeRaw`
        UPDATE "Job" AS j SET
          "attrsInputHash" = COALESCE(NULLIF(v.attrs_hash, ''), j."attrsInputHash"),
          "usInputHash"    = COALESCE(NULLIF(v.us_hash, ''), j."usInputHash")
        FROM unnest(
          ${ids}::text[], ${contentHashes}::text[], ${attrsHashes}::text[], ${usHashes}::text[]
        ) AS v(id, content_hash, attrs_hash, us_hash)
        WHERE j."id" = v.id
          AND j."contentHash" = v.content_hash
      `;
    }
    afterId = rows[rows.length - 1].id;
  }
  return result;
}

/**
 * @summary CLI entry: runs the backfill and prints counts only (no row values)
 * @tags enrichment, cli, BF-032
 */
export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  dotenv.config({ quiet: true });
  const args = parseInputHashArgs(argv);
  const prisma = new PrismaClient();
  try {
    const r = await runInputHashBackfill(prisma, args);
    console.log(
      `enrich:input-hash ${args.dryRun ? '(dry run) ' : ''}scanned=${r.scanned} attrsFilled=${r.attrsFilled} usFilled=${r.usFilled}`
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((err: unknown) => {
      const raw = err instanceof Error ? err.message : String(err);
      console.error(`❌ ${raw.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '<redacted-db-url>')}`);
      process.exit(1);
    });
}
