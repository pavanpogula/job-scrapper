// @ts-check
/**
 * @file toggles.test.mjs
 * @summary Asserts stop-the-line toggles exist in scrape-daily and discover-weekly workflows (O11).
 * @tags repo-tests, toggles, workflows
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getRepoRoot } from './_lib.mjs';
import { parseYaml } from './_yaml-lite.mjs';

test('scrape-daily.yml has SCRAPE_ENABLED and FIXER_ENABLED toggles', () => {
  const root = getRepoRoot();
  const filePath = path.join(root, '.github/workflows/scrape-daily.yml');
  const content = fs.readFileSync(filePath, 'utf-8');
  const parsed = parseYaml(content);

  const scrapeJob = parsed.jobs?.scrape;
  assert.ok(scrapeJob, 'scrape job must exist in scrape-daily.yml');
  assert.ok(
    String(scrapeJob.if).includes("vars.SCRAPE_ENABLED != 'false'"),
    `scrape job must guard with vars.SCRAPE_ENABLED != 'false', found: ${scrapeJob.if}`
  );

  const fixerJob = parsed.jobs?.fixer;
  assert.ok(fixerJob, 'fixer job must exist in scrape-daily.yml');
  assert.ok(
    String(fixerJob.if).includes("vars.FIXER_ENABLED != 'false'"),
    `fixer job must guard with vars.FIXER_ENABLED != 'false', found: ${fixerJob.if}`
  );

  // Check enrich step in scrape job
  const enrichStep = scrapeJob.steps?.find(
    (/** @type {any} */ s) => s.name === 'Enrich active companies metadata' || s.run?.includes('enrich:companies')
  );
  assert.ok(enrichStep, 'Enrich active companies metadata step must exist');
  assert.ok(
    String(enrichStep.if).includes('inputs.fixture_report'),
    `enrich step must guard against fixture_report, found: ${enrichStep.if}`
  );
  assert.ok(
    String(enrichStep.run).includes('--sources=$EFFECTIVE_SOURCES'),
    `enrich step must pass --sources=$EFFECTIVE_SOURCES, found: ${enrichStep.run}`
  );

  // G6: Check inputs in workflow_dispatch
  const dispatchInputs = parsed.on?.workflow_dispatch?.inputs;
  assert.ok(dispatchInputs, 'workflow_dispatch inputs must exist in scrape-daily.yml');
  assert.ok(dispatchInputs.sources, 'inputs.sources must exist in scrape-daily.yml');
  assert.ok(dispatchInputs.force_publish, 'inputs.force_publish must exist in scrape-daily.yml');
  assert.ok(dispatchInputs.deactivate_source, 'inputs.deactivate_source must exist in scrape-daily.yml');

  // G6: Check effective sources expression in env
  const env = scrapeJob.env || {};
  assert.ok(
    String(env.EFFECTIVE_SOURCES).includes("vars.GREENHOUSE_ENABLED == 'true'"),
    `scrape job env must define EFFECTIVE_SOURCES checking GREENHOUSE_ENABLED, found: ${env.EFFECTIVE_SOURCES}`
  );

  // G6: Check deactivate_source step
  const deactivateStep = scrapeJob.steps?.find(
    (/** @type {any} */ s) => s.run?.includes('source:deactivate')
  );
  assert.ok(deactivateStep, 'source:deactivate step must exist in scrape-daily.yml');

  // A rollback run skips the scrape, so classify (which needs a report and exits 1 without one) must be skipped too
  const classifyStep = scrapeJob.steps?.find((/** @type {any} */ s) => s.id === 'classify');
  assert.ok(classifyStep, 'classify step must exist in scrape-daily.yml');
  assert.ok(
    String(classifyStep.if).includes('inputs.deactivate_source'),
    `classify step must be skipped for deactivate_source runs, found: ${classifyStep.if}`
  );
  assert.ok(
    String(deactivateStep.if).includes('inputs.deactivate_source'),
    `deactivate step must check inputs.deactivate_source, found: ${deactivateStep.if}`
  );

  // G6: Check scrape step passes --sources=$EFFECTIVE_SOURCES
  const scrapeStep = scrapeJob.steps?.find(
    (/** @type {any} */ s) => s.id === 'scrape' || s.name === 'Run scrape or fixture'
  );
  assert.ok(scrapeStep, 'scrape step must exist');
  assert.ok(
    String(scrapeStep.run).includes('--sources=$EFFECTIVE_SOURCES'),
    `scrape step must pass --sources=$EFFECTIVE_SOURCES, found: ${scrapeStep.run}`
  );

  // G6: force_publish only affects publish_only, never --accept-data-loss
  assert.ok(
    String(scrapeStep.run).includes('force_publish') && String(scrapeStep.run).includes('publish_only'),
    'force_publish must only be checked in the publish_only branch'
  );
});

test('workflows invariant: no workflow ever includes --accept-data-loss', () => {
  const root = getRepoRoot();
  const workflowsDir = path.join(root, '.github/workflows');
  const files = fs.readdirSync(workflowsDir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));
  for (const file of files) {
    const content = fs.readFileSync(path.join(workflowsDir, file), 'utf-8');
    assert.ok(
      !content.includes('--accept-data-loss'),
      `Workflow ${file} must NEVER include --accept-data-loss`
    );
  }
});

test('discover-weekly.yml has DISCOVERY_ENABLED toggle', () => {
  const root = getRepoRoot();
  const filePath = path.join(root, '.github/workflows/discover-weekly.yml');
  const content = fs.readFileSync(filePath, 'utf-8');
  const parsed = parseYaml(content);

  const discoverJob = parsed.jobs?.discover;
  assert.ok(discoverJob, 'discover job must exist in discover-weekly.yml');
  assert.ok(
    String(discoverJob.if).includes("vars.DISCOVERY_ENABLED != 'false'"),
    `discover job must guard with vars.DISCOVERY_ENABLED != 'false', found: ${discoverJob.if}`
  );

  const ghJob = parsed.jobs?.['discover-greenhouse'];
  assert.ok(ghJob, 'discover-greenhouse job must exist in discover-weekly.yml');
  assert.ok(
    String(ghJob.if).includes("vars.DISCOVERY_GREENHOUSE_ENABLED == 'true'"),
    `discover-greenhouse job must guard with vars.DISCOVERY_GREENHOUSE_ENABLED == 'true', found: ${ghJob.if}`
  );
  assert.equal(ghJob['timeout-minutes'] || ghJob.timeout_minutes, 30, 'discover-greenhouse must have 30 min timeout');
  assert.equal(ghJob.needs, 'discover', 'discover-greenhouse must run after discover job');

  const ghSteps = ghJob.steps || [];
  const dbPushIndex = ghSteps.findIndex((s) => String(s.run).includes('prisma db push'));
  assert.ok(dbPushIndex !== -1, 'discover-greenhouse must have a prisma db push step');
  const runGhDiscoveryIndex = ghSteps.findIndex((s) =>
    String(s.run).includes('npm run discover -- --source=greenhouse --enrich')
  );
  assert.ok(runGhDiscoveryIndex !== -1, 'discover-greenhouse must run npm run discover -- --source=greenhouse --enrich');
  assert.ok(dbPushIndex < runGhDiscoveryIndex, 'discover-greenhouse db push must run before discovery');

  const leverJob = parsed.jobs?.['discover-lever'];
  assert.ok(leverJob, 'discover-lever job must exist in discover-weekly.yml');
  assert.ok(
    String(leverJob.if).includes("vars.DISCOVERY_LEVER_ENABLED == 'true'"),
    `discover-lever job must guard with vars.DISCOVERY_LEVER_ENABLED == 'true', found: ${leverJob.if}`
  );
  assert.equal(leverJob['timeout-minutes'] || leverJob.timeout_minutes, 120, 'discover-lever must have 120 min timeout');
  assert.equal(leverJob.needs, 'discover-greenhouse', 'discover-lever must run after discover-greenhouse');
  assert.equal(leverJob.concurrency, undefined, 'discover-lever must not set job-level concurrency (avoids deadlock with workflow group)');

  const leverSteps = leverJob.steps || [];
  const leverDbPushIdx = leverSteps.findIndex((s) => String(s.run).includes('prisma db push'));
  assert.ok(leverDbPushIdx !== -1, 'discover-lever must have a prisma db push step');

  const restoreIdx = leverSteps.findIndex(
    (s) =>
      String(s.uses).startsWith('actions/cache/restore') &&
      String(s.with?.path).includes('backend/output/lever-discovery-state.json')
  );
  assert.ok(restoreIdx !== -1, 'discover-lever must restore backend/output/lever-discovery-state.json cache');

  const runLeverIdx = leverSteps.findIndex((s) =>
    String(s.run).includes('npm run discover -- --source=lever --enrich')
  );
  assert.ok(runLeverIdx !== -1, 'discover-lever must run npm run discover -- --source=lever --enrich');

  const saveIdx = leverSteps.findIndex(
    (s) =>
      String(s.uses).startsWith('actions/cache/save') &&
      String(s.if).includes('always()') &&
      String(s.with?.path).includes('backend/output/lever-discovery-state.json')
  );
  assert.ok(saveIdx !== -1, 'discover-lever must save backend/output/lever-discovery-state.json cache with if: always()');

  assert.ok(leverDbPushIdx < runLeverIdx, 'discover-lever db push must run before discovery');
  assert.ok(restoreIdx < runLeverIdx && runLeverIdx < saveIdx, 'discover-lever must restore before and save after running discovery');
});

test('scrape-daily.yml wires LEVER_ENABLED and STAGED_SCRAPE with a timeout below the cron cadence', () => {
  const root = getRepoRoot();
  const content = fs.readFileSync(path.join(root, '.github/workflows/scrape-daily.yml'), 'utf-8');
  const parsed = parseYaml(content);
  const scrapeJob = parsed.jobs?.scrape;
  assert.ok(scrapeJob, 'scrape job must exist');

  // EFFECTIVE_SOURCES stays a job-level env expression and now also checks LEVER_ENABLED
  const env = scrapeJob.env || {};
  const effective = String(env.EFFECTIVE_SOURCES);
  assert.ok(effective.includes("vars.GREENHOUSE_ENABLED == 'true'"), 'EFFECTIVE_SOURCES must check GREENHOUSE_ENABLED');
  assert.ok(effective.includes("vars.LEVER_ENABLED == 'true'"), 'EFFECTIVE_SOURCES must check LEVER_ENABLED');
  assert.ok(effective.includes("format('ashby{0}{1}'"), 'EFFECTIVE_SOURCES must start from ashby and append the enabled sources');
  assert.ok(String(env.LEVER_ENABLED).includes('vars.LEVER_ENABLED'), 'LEVER_ENABLED env must come from the repo variable');
  assert.ok(String(env.STAGED_SCRAPE).includes('vars.STAGED_SCRAPE'), 'STAGED_SCRAPE env must come from the repo variable');

  // The job timeout must stay below the 2-hour cadence (an overrun only queues the next run in scrape-production)
  const cron = String(parsed.on?.schedule?.[0]?.cron);
  const hours = cron.split(' ')[1].split(',').map((h) => parseInt(h, 10)).sort((a, b) => a - b);
  let minGapMinutes = Infinity;
  for (let i = 0; i < hours.length; i++) {
    const next = hours[(i + 1) % hours.length] + (i + 1 === hours.length ? 24 : 0);
    minGapMinutes = Math.min(minGapMinutes, (next - hours[i]) * 60);
  }
  assert.equal(minGapMinutes, 120, 'scheduled runs must stay 2 hours apart (or update the timeout rule and docs)');
  const timeout = Number(scrapeJob['timeout-minutes']);
  assert.equal(timeout, 150, 'scrape job timeout must be 150 minutes (hand-dispatched backfills run up to 130)');
  const SCHEDULED_WORST_CASE_MIN = 115; // setup 5 + companies 8 + Ashby 15 + Greenhouse 15 + Lever 50 + classify 2 + enrich 17 + job export and upload 3 (ADR-0025)
  assert.ok(SCHEDULED_WORST_CASE_MIN <= minGapMinutes - 5, `a scheduled run (worst ${SCHEDULED_WORST_CASE_MIN} min) must end before the next one (gap ${minGapMinutes})`);
  assert.equal(cron, '0 1,3,15,17,19,21,23 * * *', 'scheduled runs: every 2 hours, 7 AM to 7 PM PST');
  const scheduledScrapeStep = scrapeJob.steps.find((s) => s.id === 'scrape');
  assert.ok(String(scheduledScrapeStep.env.LEVER_STAGE_MIN_INPUT).includes("github.event_name == 'schedule' && '45'"), 'scheduled runs cap the Lever stage at 45 minutes');
  assert.equal(scrapeJob.concurrency, undefined, 'scrape job must not set job-level concurrency (workflow-level group serializes runs)');

  // New dispatch inputs and the rollback choice
  const inputs = parsed.on?.workflow_dispatch?.inputs;
  assert.ok(inputs.staged, 'inputs.staged must exist');
  assert.ok(inputs.lever_max_boards, 'inputs.lever_max_boards must exist');
  assert.ok(inputs.lever_stage_min, 'inputs.lever_stage_min must exist');
  assert.ok(inputs.deactivate_source.options.includes('lever'), 'deactivate_source options must include lever');

  // The scrape step adds --staged only for the input or the variable, and the Lever flags only when set and validated
  const scrapeStep = scrapeJob.steps?.find((/** @type {any} */ s) => s.id === 'scrape');
  const run = String(scrapeStep.run);
  assert.ok(run.includes('"$STAGED_INPUT" = "true"') && run.includes('"$STAGED_SCRAPE" = "true"'), 'staged must depend on the input or STAGED_SCRAPE');
  assert.ok(run.includes('--staged'), 'scrape step must pass --staged');
  assert.ok(run.includes('--lever-max-boards=$LEVER_MAX_BOARDS_INPUT'), 'lever_max_boards must be passed through');
  assert.ok(run.includes('--lever-stage-min=$LEVER_STAGE_MIN_INPUT'), 'lever_stage_min must be passed through');
  assert.ok(run.includes('[ -n "$LEVER_MAX_BOARDS_INPUT" ]') && run.includes('[ -n "$LEVER_STAGE_MIN_INPUT" ]'), 'Lever flags only when the inputs are set');
  assert.ok(run.includes("grep -Eq '^([0-9]+|all)$'") && run.includes("grep -Eq '^[0-9]+$'"), 'Lever inputs must be validated as digits (or all)');
  assert.ok(!run.includes('${{ inputs.lever'), 'Lever inputs must reach the shell through env vars, never interpolated into the script');
  assert.ok(String(scrapeStep.env?.LEVER_MAX_BOARDS_INPUT).includes('inputs.lever_max_boards'), 'LEVER_MAX_BOARDS_INPUT env must come from the input');
});

test('scrape-daily.yml wires job attribute enrichment behind ENRICH_ENABLED and an enrich_backfill dispatch', () => {
  const root = getRepoRoot();
  const content = fs.readFileSync(path.join(root, '.github/workflows/scrape-daily.yml'), 'utf-8');
  const parsed = parseYaml(content);

  const inputs = parsed.on?.workflow_dispatch?.inputs;
  assert.ok(inputs?.enrich_backfill, 'inputs.enrich_backfill must exist');
  assert.equal(inputs.enrich_backfill.type, 'boolean', 'inputs.enrich_backfill must be boolean');
  assert.equal(inputs.enrich_backfill.default, false, 'inputs.enrich_backfill default must be false');
  assert.ok(inputs?.enrich_budget_min, 'inputs.enrich_budget_min must exist');
  assert.equal(inputs.enrich_budget_min.default, '120', 'inputs.enrich_budget_min default must be 120');

  const scrapeJob = parsed.jobs?.scrape;
  assert.ok(scrapeJob, 'scrape job must exist');
  assert.equal(Number(scrapeJob['timeout-minutes']), 150, 'scrape job timeout-minutes must stay 150');
  assert.equal(scrapeJob.concurrency, undefined, 'scrape job must not set job-level concurrency');

  const steps = scrapeJob.steps || [];
  const enrichCompaniesStep = steps.find((/** @type {any} */ s) => s.name === 'Enrich active companies metadata');
  const scrapeStep = steps.find((/** @type {any} */ s) => s.id === 'scrape');
  const classifyStep = steps.find((/** @type {any} */ s) => s.id === 'classify');
  const enrichAttrStep = steps.find((/** @type {any} */ s) => s.name === 'Enrich job attributes');
  const backfillStep = steps.find((/** @type {any} */ s) => s.name === 'Backfill job attributes');
  const uploadStep = steps.find((/** @type {any} */ s) => s.name === 'Upload scrape report artifact');

  assert.ok(enrichCompaniesStep, 'Enrich active companies metadata step must exist');
  assert.ok(scrapeStep, 'Run scrape or fixture step must exist');
  assert.ok(classifyStep, 'Classify scrape telemetry step must exist');
  assert.ok(enrichAttrStep, 'Enrich job attributes step must exist');
  assert.ok(backfillStep, 'Backfill job attributes step must exist');
  assert.ok(uploadStep, 'Upload scrape report artifact step must exist');

  assert.ok(
    String(scrapeStep.if).includes('inputs.enrich_backfill != true'),
    `scrape step must skip on enrich_backfill, found: ${scrapeStep.if}`
  );
  assert.ok(
    String(classifyStep.if).includes('inputs.enrich_backfill != true'),
    `classify step must skip on enrich_backfill, found: ${classifyStep.if}`
  );
  assert.ok(
    String(enrichCompaniesStep.if).includes('inputs.enrich_backfill != true'),
    `Enrich active companies metadata step must skip on enrich_backfill, found: ${enrichCompaniesStep.if}`
  );

  const classifyIdx = steps.indexOf(classifyStep);
  const enrichIdx = steps.indexOf(enrichAttrStep);
  const backfillIdx = steps.indexOf(backfillStep);
  const uploadIdx = steps.indexOf(uploadStep);
  assert.ok(
    classifyIdx < enrichIdx && enrichIdx < backfillIdx && backfillIdx < uploadIdx,
    `step order must be classify (${classifyIdx}) < Enrich job attributes (${enrichIdx}) < Backfill job attributes (${backfillIdx}) < Upload artifact (${uploadIdx})`
  );

  const enrichIf = String(enrichAttrStep.if);
  assert.ok(enrichIf.includes("vars.ENRICH_ENABLED == 'true'"), 'Enrich job attributes must gate on ENRICH_ENABLED');
  assert.ok(enrichIf.includes('inputs.enrich_backfill != true'), 'Enrich job attributes must skip on backfill');
  assert.ok(enrichIf.includes('inputs.fixture_report'), 'Enrich job attributes must guard fixture_report');
  assert.ok(enrichIf.includes('inputs.deactivate_source'), 'Enrich job attributes must guard deactivate_source');
  assert.ok(enrichIf.includes('inputs.publish_only != true'), 'Enrich job attributes must guard publish_only');
  assert.ok(
    enrichIf.includes("steps.scrape.outputs.exit_code == '0'") &&
      enrichIf.includes("steps.scrape.outputs.exit_code == '2'"),
    'Enrich job attributes must run only when scrape exit_code is 0 or 2'
  );
  assert.equal(enrichAttrStep['continue-on-error'], true, 'Enrich job attributes must be continue-on-error: true');
  assert.equal(Number(enrichAttrStep['timeout-minutes']), 15, 'Enrich job attributes timeout-minutes must be 15');

  const enrichRun = String(enrichAttrStep.run);
  assert.ok(enrichRun.includes('enrich:jobs'), 'Enrich job attributes must run enrich:jobs');
  assert.ok(enrichRun.includes('--budget-min=10'), 'Enrich job attributes must use --budget-min=10');
  assert.ok(enrichRun.includes('MAX_CALLS=300'), 'Enrich job attributes must default MAX_CALLS=300');
  assert.ok(enrichRun.includes('--model-max-calls=$MAX_CALLS'), 'Enrich job attributes must pass --model-max-calls=$MAX_CALLS');
  assert.ok(enrichRun.includes("grep -Eq '^[0-9]+$'"), 'Enrich job attributes must validate GEMINI_MAX_CALLS');
  assert.ok(
    String(enrichAttrStep.env?.GEMINI_MAX_CALLS_VAR).includes('vars.GEMINI_MAX_CALLS'),
    'GEMINI_MAX_CALLS_VAR must come from vars.GEMINI_MAX_CALLS in Enrich job attributes'
  );

  assert.ok(
    String(backfillStep.if).includes('inputs.enrich_backfill == true'),
    'Backfill job attributes if condition must include inputs.enrich_backfill == true'
  );
  assert.equal(
    backfillStep['continue-on-error'],
    undefined,
    'Backfill job attributes must not set continue-on-error'
  );
  assert.equal(Number(backfillStep['timeout-minutes']), 140, 'Backfill job attributes timeout-minutes must be 140');

  const backfillRun = String(backfillStep.run);
  assert.ok(backfillRun.includes('--all'), 'Backfill job attributes must pass --all');
  assert.ok(backfillRun.includes("grep -Eq '^[0-9]+$'"), 'Backfill job attributes must validate digits');
  assert.ok(
    !backfillRun.includes('${{ inputs.enrich_budget_min'),
    'Backfill script must never splice inputs.enrich_budget_min directly'
  );
  assert.ok(
    String(backfillStep.env?.ENRICH_BUDGET_INPUT).includes('inputs.enrich_budget_min'),
    'ENRICH_BUDGET_INPUT must come from inputs.enrich_budget_min'
  );
  assert.ok(
    String(backfillStep.env?.GEMINI_MAX_CALLS_VAR).includes('vars.GEMINI_MAX_CALLS'),
    'GEMINI_MAX_CALLS_VAR must come from vars.GEMINI_MAX_CALLS in Backfill job attributes'
  );
});

test('scrape-daily.yml passes Gemini settings only to the four enrichment steps', () => {
  const root = getRepoRoot();
  const content = fs.readFileSync(path.join(root, '.github/workflows/scrape-daily.yml'), 'utf-8');
  const parsed = parseYaml(content);

  const geminiSteps = new Set([
    'Enrich job attributes',
    'Backfill job attributes',
    'Enrich US eligibility',
    'Backfill US eligibility',
  ]);
  const foundSteps = new Set();

  for (const [jobId, job] of Object.entries(parsed.jobs || {})) {
    const jobEnvStr = JSON.stringify(job?.env || {});
    assert.ok(!jobEnvStr.includes('GEMINI_API_KEY'), `${jobId} job-level env must not contain GEMINI_API_KEY`);

    for (const step of job?.steps || []) {
      const stepName = String(step?.name || '');
      const envStr = JSON.stringify(step?.env || {});
      const withStr = JSON.stringify(step?.with || {});
      const runStr = String(step?.run || '');

      if (geminiSteps.has(stepName)) {
        foundSteps.add(stepName);
        assert.ok(
          String(step.env?.GEMINI_API_KEY).includes('secrets.GEMINI_API_KEY'),
          `${stepName} must set GEMINI_API_KEY from secrets.GEMINI_API_KEY`
        );
        assert.ok(
          String(step.env?.GEMINI_ENABLED).includes('vars.GEMINI_ENABLED'),
          `${stepName} must set GEMINI_ENABLED from vars.GEMINI_ENABLED`
        );
        assert.ok(
          String(step.env?.GEMINI_MODEL).includes('vars.GEMINI_MODEL'),
          `${stepName} must set GEMINI_MODEL from vars.GEMINI_MODEL`
        );
        if (stepName === 'Backfill US eligibility') {
          assert.ok(!envStr.includes('GEMINI_MAX_CALLS'), 'Backfill US eligibility must not read GEMINI_MAX_CALLS');
          assert.ok(
            String(step.env?.US_ENRICH_MAX_CALLS_INPUT).includes('inputs.us_enrich_max_calls'),
            'Backfill US eligibility must keep US_ENRICH_MAX_CALLS_INPUT from inputs.us_enrich_max_calls'
          );
        } else {
          assert.ok(
            String(step.env?.GEMINI_MAX_CALLS_VAR).includes('vars.GEMINI_MAX_CALLS'),
            `${stepName} must keep GEMINI_MAX_CALLS_VAR from vars.GEMINI_MAX_CALLS`
          );
        }
        if (stepName === 'Backfill job attributes' || stepName === 'Backfill US eligibility') {
          assert.ok(
            String(step.env?.ENRICH_BUDGET_INPUT).includes('inputs.enrich_budget_min'),
            `${stepName} must keep ENRICH_BUDGET_INPUT`
          );
        }
        assert.ok(!withStr.includes('GEMINI_API_KEY'), `${stepName} with block must not contain GEMINI_API_KEY`);
        assert.ok(!runStr.includes('GEMINI_API_KEY'), `${stepName} run block must not reference GEMINI_API_KEY directly`);
      } else {
        const combined = `${envStr}\n${withStr}\n${runStr}`;
        assert.ok(
          !combined.includes('GEMINI_API_KEY'),
          `Non-enrichment step "${stepName}" in job "${jobId}" must not mention GEMINI_API_KEY`
        );
      }
    }
  }

  assert.equal(foundSteps.size, geminiSteps.size, 'All four enrichment steps must exist in scrape-daily.yml');
});

test('scrape-daily.yml has a read-only location_audit dispatch', () => {
  const root = getRepoRoot();
  const content = fs.readFileSync(path.join(root, '.github/workflows/scrape-daily.yml'), 'utf-8');
  const parsed = parseYaml(content);

  const inputs = parsed.on?.workflow_dispatch?.inputs || {};
  assert.ok(inputs.location_audit, 'location_audit dispatch input must exist');
  assert.equal(inputs.location_audit.type, 'boolean', 'location_audit type must be boolean');
  assert.equal(inputs.location_audit.default, false, 'location_audit default must be false');
  assert.ok(Object.keys(inputs).length <= 25, 'workflow_dispatch inputs must not exceed GitHub limit of 25');

  const steps = parsed.jobs?.scrape?.steps || [];
  const auditStep = steps.find((/** @type {any} */ s) => s.name === 'Location audit');
  const backfillStep = steps.find((/** @type {any} */ s) => s.name === 'Backfill job attributes');
  const uploadStep = steps.find((/** @type {any} */ s) => s.name === 'Upload scrape report artifact');

  assert.ok(auditStep, 'Location audit step must exist');
  assert.ok(backfillStep, 'Backfill job attributes step must exist');
  assert.ok(uploadStep, 'Upload scrape report artifact step must exist');
  assert.ok(
    steps.indexOf(backfillStep) < steps.indexOf(auditStep) && steps.indexOf(auditStep) < steps.indexOf(uploadStep),
    'Location audit must run after Backfill job attributes and before Upload scrape report artifact'
  );
  assert.equal(String(auditStep.if), 'inputs.location_audit == true', 'Location audit if must be inputs.location_audit == true');
  assert.ok(Number(auditStep['timeout-minutes']) <= 15, 'Location audit timeout-minutes must be <= 15');
  assert.equal(String(auditStep.run).trim(), 'npm run audit:location', 'Location audit must run npm run audit:location');
  assert.ok(!JSON.stringify(auditStep).includes('GEMINI_'), 'Location audit must not reference any GEMINI_ setting');

  const skippedStepNames = [
    'Enrich active companies metadata',
    'Run scrape or fixture',
    'Classify scrape telemetry',
    'Enrich job attributes',
    'Enrich US eligibility',
    'Backfill job attributes',
    'Backfill US eligibility',
  ];
  for (const name of skippedStepNames) {
    const step = steps.find((/** @type {any} */ s) => s.name === name);
    assert.ok(step, `${name} step must exist`);
    assert.ok(
      String(step.if || '').includes('inputs.location_audit != true'),
      `${name} step must skip when inputs.location_audit == true`
    );
  }
});

test('scrape-daily.yml wires US_ENRICH_ENABLED step and us_enrich_backfill dispatch', () => {
  const root = getRepoRoot();
  const content = fs.readFileSync(path.join(root, '.github/workflows/scrape-daily.yml'), 'utf-8');
  const parsed = parseYaml(content);

  const inputs = parsed.on?.workflow_dispatch?.inputs || {};
  assert.ok(inputs.us_enrich_backfill, 'inputs.us_enrich_backfill must exist');
  assert.equal(inputs.us_enrich_backfill.type, 'boolean', 'inputs.us_enrich_backfill must be boolean');
  assert.equal(inputs.us_enrich_backfill.default, false, 'inputs.us_enrich_backfill default must be false');
  assert.ok(inputs.us_enrich_max_calls, 'inputs.us_enrich_max_calls must exist');
  assert.equal(inputs.us_enrich_max_calls.default, '3000', 'inputs.us_enrich_max_calls default must be 3000');

  const steps = parsed.jobs?.scrape?.steps || [];
  const enrichAttrStep = steps.find((/** @type {any} */ s) => s.name === 'Enrich job attributes');
  const enrichUsStep = steps.find((/** @type {any} */ s) => s.name === 'Enrich US eligibility');
  const backfillAttrStep = steps.find((/** @type {any} */ s) => s.name === 'Backfill job attributes');
  const backfillUsStep = steps.find((/** @type {any} */ s) => s.name === 'Backfill US eligibility');
  const auditStep = steps.find((/** @type {any} */ s) => s.name === 'Location audit');

  assert.ok(enrichUsStep, 'Enrich US eligibility step must exist');
  assert.ok(backfillUsStep, 'Backfill US eligibility step must exist');
  assert.equal(steps.indexOf(enrichUsStep), steps.indexOf(enrichAttrStep) + 1, 'Enrich US eligibility must follow Enrich job attributes');
  assert.ok(steps.indexOf(backfillAttrStep) < steps.indexOf(backfillUsStep), 'Backfill US eligibility must follow Backfill job attributes');
  assert.ok(steps.indexOf(backfillUsStep) < steps.indexOf(auditStep), 'Backfill US eligibility must run before Location audit');

  const skippedOnUsBackfill = [
    'Enrich active companies metadata',
    'Run scrape or fixture',
    'Classify scrape telemetry',
    'Enrich job attributes',
    'Enrich US eligibility',
    'Backfill job attributes',
  ];
  for (const name of skippedOnUsBackfill) {
    const step = steps.find((/** @type {any} */ s) => s.name === name);
    assert.ok(
      String(step.if || '').includes('inputs.us_enrich_backfill != true'),
      `${name} step must skip when inputs.us_enrich_backfill == true`
    );
  }

  const usIf = String(enrichUsStep.if);
  assert.ok(usIf.includes("vars.US_ENRICH_ENABLED == 'true'"), 'Enrich US eligibility must gate on US_ENRICH_ENABLED');
  assert.ok(usIf.includes('inputs.enrich_backfill != true'), 'Enrich US eligibility must skip on attribute backfill');
  assert.ok(usIf.includes('inputs.fixture_report'), 'Enrich US eligibility must guard fixture_report');
  assert.ok(usIf.includes('inputs.deactivate_source'), 'Enrich US eligibility must guard deactivate_source');
  assert.ok(usIf.includes('inputs.publish_only != true'), 'Enrich US eligibility must guard publish_only');
  assert.equal(enrichUsStep['continue-on-error'], true, 'Enrich US eligibility must be continue-on-error: true');
  assert.equal(Number(enrichUsStep['timeout-minutes']), 15, 'Enrich US eligibility timeout-minutes must be 15');
  assert.ok(String(enrichUsStep.run).includes('enrich:us -- --budget-min=10 --model-max-calls=$MAX_CALLS'));

  const backfillUsIf = String(backfillUsStep.if);
  assert.ok(backfillUsIf.includes('inputs.us_enrich_backfill == true'), 'Backfill US eligibility must check us_enrich_backfill == true');
  assert.ok(backfillUsIf.includes('inputs.enrich_backfill != true'), 'Backfill US eligibility must skip when enrich_backfill == true');
  assert.equal(backfillUsStep['continue-on-error'], undefined, 'Backfill US eligibility must not set continue-on-error');
  assert.equal(Number(backfillUsStep['timeout-minutes']), 140, 'Backfill US eligibility timeout-minutes must be 140');
  const backfillUsRun = String(backfillUsStep.run);
  assert.ok(backfillUsRun.includes('enrich:us -- --all --budget-min=$ENRICH_BUDGET_INPUT --model-max-calls=$MAX_CALLS'));
  assert.ok(!backfillUsRun.includes('GEMINI_MAX_CALLS'), 'Backfill US eligibility must not read GEMINI_MAX_CALLS');
});

test('scrape-daily.yml exports jobs behind EXPORT_ENABLED and uploads a short-lived job-export artifact (ADR-0025)', () => {
  const root = getRepoRoot();
  const content = fs.readFileSync(path.join(root, '.github/workflows/scrape-daily.yml'), 'utf-8');
  const parsed = parseYaml(content);
  const scrapeJob = parsed.jobs?.scrape;
  const steps = scrapeJob?.steps || [];

  const checkout = steps.find((/** @type {any} */ s) => s.name === 'Checkout repository');
  assert.ok(
    String(checkout?.with?.['sparse-checkout'] || '').includes('scripts/job-export'),
    'scrape checkout must include scripts/job-export in sparse-checkout'
  );

  const enrichUsStep = steps.find((/** @type {any} */ s) => s.name === 'Enrich US eligibility');
  const exportStep = steps.find((/** @type {any} */ s) => s.name === 'Export jobs for the job search');
  const uploadStep = steps.find((/** @type {any} */ s) => s.name === 'Upload job export artifact');
  assert.ok(exportStep, 'Export jobs for the job search step must exist');
  assert.ok(uploadStep, 'Upload job export artifact step must exist');
  assert.equal(steps.indexOf(exportStep), steps.indexOf(enrichUsStep) + 1, 'Export must run right after Enrich US eligibility');
  assert.equal(steps.indexOf(uploadStep), steps.indexOf(exportStep) + 1, 'Upload must run right after Export');

  const exportIf = String(exportStep.if);
  assert.ok(exportIf.includes("vars.EXPORT_ENABLED == 'true'"), 'Export must gate on EXPORT_ENABLED');
  for (const guard of [
    'inputs.enrich_backfill != true',
    'inputs.us_enrich_backfill != true',
    'inputs.location_audit != true',
    'inputs.fixture_report',
    'inputs.deactivate_source',
    'inputs.publish_only != true',
    "steps.scrape.outputs.exit_code == '0'",
    "steps.scrape.outputs.exit_code == '2'",
  ]) {
    assert.ok(exportIf.includes(guard), `Export step must guard ${guard}`);
  }
  assert.equal(exportStep.id, 'export', 'Export step must have id export');
  assert.equal(exportStep['continue-on-error'], true, 'Export must be continue-on-error: true (never fails the scrape)');
  assert.ok(Number(exportStep['timeout-minutes']) <= 3, 'Export timeout-minutes must be at most 3 (it is counted in SCHEDULED_WORST_CASE_MIN)');

  const exportRun = String(exportStep.run);
  assert.ok(exportRun.includes('scripts/job-export/export_jobs.py'), 'Export must run scripts/job-export/export_jobs.py');
  assert.ok(exportRun.includes('--sources ashby,greenhouse,lever'), 'Export must include all three sources');
  assert.ok(!exportRun.includes('--hide-applied'), 'CI export must not hide applied jobs (the tracker stays on the owner Mac)');
  assert.ok(exportRun.includes('set -o pipefail'), 'Export must set pipefail so a failed export is not masked by tee');

  const exportStr = JSON.stringify(exportStep);
  for (const secret of ['GEMINI_API_KEY', 'REDIS_URL', 'secrets.']) {
    assert.ok(!exportStr.includes(secret), `Export step must not reference ${secret} (DATABASE_URL comes from the job env)`);
  }

  assert.equal(String(uploadStep.if), "steps.export.outcome == 'success'", 'Upload must run only when the export succeeded');
  assert.equal(uploadStep['continue-on-error'], true, 'Upload must be continue-on-error: true (an artifact hiccup must not fail the scrape)');
  assert.ok(Number(uploadStep['timeout-minutes']) > 0, 'Upload needs timeout-minutes so a hung upload cannot eat the scheduled budget');
  assert.ok(Number(exportStep['timeout-minutes']) + Number(uploadStep['timeout-minutes']) <= 3, 'Export + upload timeouts must total at most 3 min (counted in SCHEDULED_WORST_CASE_MIN)');
  assert.equal(String(exportStep['working-directory']), '.', 'Export must run from the repo root (working-directory: .), not the job default backend/');
  const failStep = steps.find((/** @type {any} */ s) => s.name === 'Report job export failure');
  assert.ok(failStep, 'Report job export failure step must exist');
  assert.equal(String(failStep.if), "steps.export.outcome == 'failure'", 'Failure report must run only when the export failed');
  assert.ok(String(failStep.run).includes('GITHUB_STEP_SUMMARY'), 'Failure report must write to the step summary');
  assert.equal(steps.indexOf(failStep), steps.indexOf(uploadStep) + 1, 'Failure report must follow the upload step');
  assert.ok(exportRun.includes('2160'), 'Export must reject EXPORT_WITHIN outside 1h..90d (2160 h), like parse_within, and fall back to 1d');
  assert.ok(String(uploadStep.uses).startsWith('actions/upload-artifact@'), 'Upload must use actions/upload-artifact');
  assert.equal(uploadStep.with?.name, 'job-export', 'Artifact name must be job-export');
  assert.ok(String(uploadStep.with?.path).includes('jobs-latest.'), 'Artifact must contain only the jobs-latest files');
  const retention = Number(uploadStep.with?.['retention-days']);
  assert.ok(retention >= 1 && retention <= 7, 'Artifact retention-days must be 1 to 7');
});
