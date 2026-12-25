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

function countBrowserCases(selection) {
  const result = execFileSync(process.execPath, [
    'node_modules/@playwright/test/cli.js', 'test', ...selection, '--list', '--reporter=json',
  ], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const { suites } = JSON.parse(result);
  return suites.reduce((count, suite) => count + countSuite(suite), 0);
}

const selections = Object.keys(configs).map(stage => playwrightSelection(stage));
selections.push(['--config', 'examples/fernleaf-field-services/playwright.config.ts']);
const browserCases = selections.reduce((count, selection) => count + countBrowserCases(selection), 0);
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
if (total > budget.cap) console.warn(`The suite is ${total - budget.cap} over its budget of ${budget.cap} tests.`);
