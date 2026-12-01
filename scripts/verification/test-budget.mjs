import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { configs, playwrightSelection } from './plan.mjs';

const budget = JSON.parse(readFileSync(new URL('../../test-budget.json', import.meta.url), 'utf8'));
if (!Number.isSafeInteger(budget.cap) || budget.cap < 1) throw new Error('Invalid test cap');

function countSuite({ specs = [], suites = [] }) {
  const cases = specs.reduce((count, item) => count + item.tests.length, 0);
  return suites.reduce((count, child) => count + countSuite(child), cases);
}

function countBrowserStage(stage) {
  const result = execFileSync(process.execPath, [
    'node_modules/@playwright/test/cli.js', 'test', ...playwrightSelection(stage), '--list', '--reporter=json',
  ], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const { suites } = JSON.parse(result);
  return suites.reduce((count, suite) => count + countSuite(suite), 0);
}

const browserCases = Object.keys(configs).reduce((count, stage) => count + countBrowserStage(stage), 0);
const operationFiles = globSync('operations/**/*.test.mjs').sort();
if (!operationFiles.length) throw new Error('No Node operations tests found');
const operations = run({ files: operationFiles });
let summary;
operations.on('test:summary', result => {
  if (!result.file) summary = result;
});
for await (const output of operations.compose(spec)) process.stdout.write(output);
if (!summary) throw new Error('The Node test runner did not report operations coverage');
if (!summary.success) process.exitCode = 1;

const total = browserCases + summary.counts.tests;
console.log(`Test budget: ${total}/${budget.cap} (${browserCases} Playwright, ${summary.counts.tests} Node)`);
if (total > budget.cap) throw new Error(`Test cap exceeded by ${total - budget.cap}`);
