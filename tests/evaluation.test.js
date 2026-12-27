import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

test('evaluation reports missing and incorrect labels separately and summarizes per-format outcomes', async () => {
  const { stdout } = await run(process.execPath, ['scripts/evaluate.js'], { cwd: process.cwd(), env: { ...process.env, POPPLER_PATH: '' }, maxBuffer: 1024 * 1024 });
  const report = JSON.parse(stdout);
  assert.equal(report.dataset.origin, 'synthetic; no production or employer documents');
  assert.equal(report.dataset.labeledSnippetCount, 4);
  assert.equal(report.dataset.parserFixtureCount, 10);
  assert.equal(report.labeledText.correct + report.labeledText.missing + report.labeledText.incorrect, report.labeledText.labeledFields);
  assert.equal(report.labeledText.documents, 4);
  assert.equal(report.labeledText.labeledFields, 21);
  assert.deepEqual(Object.keys(report.parserFixtures.byType).sort(), ['image', 'pdf', 'spreadsheet']);
  assert.equal(report.parserFixtures.success + report.parserFixtures.failure, report.parserFixtures.count);
  assert.equal(report.parserFixtures.successRate + report.parserFixtures.failureRate, 1);
  for (const group of Object.values(report.parserFixtures.byType)) {
    assert.equal(group.success + group.failure, group.fixtures);
    assert.equal(typeof group.timingMs.p50, 'number');
    assert.equal(typeof group.timingMs.p95, 'number');
  }
});
