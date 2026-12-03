---
trigger: glob
globs: "backend/src/api/**, backend/api/**, backend/src/cache/**, backend/src/lib/cache/**"
description: "API and caching invariants"
---
<!-- GENERATED from docs/agents/rules/api-cache.md - DO NOT EDIT DIRECTLY -->

# API & Cache Invariants
1. Redis reads are read-through with fallback to PostgreSQL; Redis errors must never result in HTTP 500.
2. API contract in `backend/src/api/contract.ts` must maintain byte-level parity between cache HIT and PostgreSQL responses.
3. List queries never select `metadata`.
4. `salaryInterval` is ignored unless `salaryMin` or `salaryMax` is set.
5. All database access in serverless routes must pass through `DbGuard` middleware.
6. `?source=` accepts only `API_SOURCES`; `source=` views are never pre-rendered (DB path); company DTOs always carry `boardUrl`.
7. `experience`/`clearance` are parsed only by `lib/attrFilters.ts`; single-value views are pre-rendered, lists/combinations use the DB path; `clearance=exclude` = `clearanceRequired IS NOT TRUE`; the detail-index value is `contentHash:attrsFingerprint` (BF-028).
