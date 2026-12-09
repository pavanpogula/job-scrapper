// @ts-check
/**
 * @file job-export.test.mjs
 * @summary Runs the Python unit tests of scripts/job-export (the read-only job export the scheduled scrape uploads as an artifact, ADR-0025)
 * @tags repo-tests, job-export, python, ADR-0025
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getRepoRoot } from './_lib.mjs';

test('job-export: export_jobs.py exists and its Python unit tests pass', () => {
  const root = getRepoRoot();
  const dir = path.join(root, 'scripts/job-export');
  assert.ok(fs.existsSync(path.join(dir, 'export_jobs.py')), 'scripts/job-export/export_jobs.py must exist');
  assert.ok(fs.existsSync(path.join(dir, 'tests')), 'scripts/job-export/tests must exist');

  // Ubuntu runners ship PostgreSQL with initdb/pg_ctl outside PATH (/usr/lib/postgresql/<v>/bin): add them so the
  // SQL tests (read-only transaction, filters) run in CI instead of skipping.
  const pgRoot = '/usr/lib/postgresql';
  const pgBins = fs.existsSync(pgRoot)
    ? fs.readdirSync(pgRoot).sort().reverse().map((v) => path.join(pgRoot, v, 'bin')).filter((b) => fs.existsSync(b))
    : [];
  const PATH = [...pgBins, process.env.PATH ?? ''].join(path.delimiter);

  // -I: isolated mode (no user site-packages, no cwd on sys.path); -B: never write .pyc files into the repo.
  const result = spawnSync('python3', ['-I', '-B', '-m', 'unittest', 'discover', '-s', 'tests'], {
    cwd: dir,
    encoding: 'utf-8',
    env: { PATH, HOME: process.env.HOME ?? '', LANG: 'C.UTF-8' },
    timeout: 180_000,
  });
  assert.ok(!result.error, `python3 could not start: ${result.error?.message}`);
  const output = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, `Python unit tests failed:\n${output.slice(-4000)}`);
  const ran = /Ran (\d+) tests?/.exec(output);
  assert.ok(ran && Number(ran[1]) >= 15, `expected at least 15 Python tests to run, output:\n${output.slice(-1500)}`);
  if (process.env.CI) {
    // In CI the SQL tests must really run: a skipped LocalPostgresSqlTests class would hide a broken filter.
    assert.ok(!/skipped=\d+/.test(output), `Python SQL tests were skipped in CI (postgres tools missing?):\n${output.slice(-1500)}`);
  }
});
