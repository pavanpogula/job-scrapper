---
trigger: glob
globs: "backend/prisma/**"
description: "Prisma schema, migrations, and database schema invariants"
---
<!-- GENERATED from docs/agents/rules/prisma-schema.md - DO NOT EDIT DIRECTLY -->

# Prisma Schema & Database Invariants
1. **Additive Changes Only:** Schema updates must be strictly additive (new tables, new nullable columns, new indexes). Destructive drops or breaking renames are prohibited.
2. **Client Generation:** Run `npx prisma generate` in `backend/` whenever `backend/prisma/schema.prisma` is modified.
3. **Index Efficiency:** Any foreign key or query filter column (company slug, department, location, posted date) must have an accompanying index.
4. **Content Hash Parity:** Any schema change affecting job comparison fields must update `calculateContentHash` in `backend/src/core/Scraper.ts` and the hash regression test.
5. Enum values are added, never removed or renamed (`Ats`).
6. Enrichment columns (`experienceMinYears`, `clearanceRequired`, `attrs*`, `usEligible`, `usConfidence`, `usSource`, `usEvidence`, `usDescHash`) are never part of `computeJobContentHash` and are never written by the scraper.
