# Frontend Known Issues & Tech Debt

Severity: 🔴 data-correctness bug · 🟠 reliability/operational risk · 🟡 inconsistency / docs drift · ⚪ cleanup.

This document tracks known issues, technical debt, and pending alignments specific to the React 19 web application in `frontend/`.

---

## 🟡 Contract Divergences & Alignment (Tracked for Phase P8a)

### #FE-01: `JobDetail` type specifies `createdAt` and `updatedAt`
- **Location:** `frontend/src/types/api.ts`
- **Impact:** Frontend interface expects `createdAt` and `updatedAt` on `JobDetail`, but Express REST API `Server.ts` maps DB rows without these fields.
- **Resolution Plan:** Per owner decision **O3**, remove `createdAt` and `updatedAt` from `JobDetail` in Phase P8a.

### #FE-02: Search and filter queries support unindexed filter keys
- **Location:** `frontend/src/types/api.ts`, `frontend/src/store/api/jobsApi.ts`
- **Impact:** Query builder references `company`, `department`, `location`, `city`, and `sortBy=title`, which the backend API ignores or does not support.
- **Resolution Plan:** Per owner decision **O4**, remove unsupported filter parameters and `sortBy=title` from UI query types in Phase P8a.

---

## ⚪ UI & Component Tech Debt

### #FE-03: Material-UI v6 deprecation warnings on Emotion cache
- **Location:** `frontend/src/main.tsx`
- **Impact:** Console warnings in dev mode regarding Emotion cache configuration with React 19 strict mode.
- **Status:** Non-blocking; production build compiles cleanly without runtime exceptions.

### #FE-05: UI tests time out under `check-all` load
- **Location:** tests in `frontend/src/test/companyJobsTab.test.tsx` (seen: "searches through the API … resets to page 1", "shows the real total and pages through all jobs via the API") and `frontend/src/test/searchBox.test.tsx` ("clearing removes the search from the URL …").
- **Impact:** When `scripts/check-all.sh` runs the backend and frontend checks back to back on a busy machine, these tests can exceed the 5 s Vitest timeout (seen twice on 2026-12-03 on branches with no frontend changes). `npm --prefix frontend run check` alone passes 93/93.
- **Status:** Open. Re-run the frontend check alone before treating it as a regression; a durable fix is a per-test timeout or faster user-event setup.

### #FE-04: Test coverage expansion for error boundaries
- **Location:** `frontend/src/components/`
- **Impact:** Core components are tested with Vitest + MSW (14 tests in 5 suites), but offline and edge error state handling relies on fallback UI without dedicated unit test cases.
- **Status:** Planned for post-migration UI test hardening.

### #FE-06: Global facet counts on filter options
- **Location:** `frontend/src/store/api/jobsApi.ts` (`getFacets`), `frontend/src/components/jobs/JobFiltersBar.tsx`
- **Impact:** `/v1/facets` takes no query arguments (`getFacets()`), so Experience and Security clearance facet counts reflect global active counts and do not narrow dynamically with other active filters.
- **Status:** Known limitation (by design per E4 D3).
