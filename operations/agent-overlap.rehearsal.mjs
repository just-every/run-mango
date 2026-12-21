import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkWelcomeOverlap } from './fixtures/welcome-overlap.mjs';

test('isolated return to the exact pre-delegation Worker retains reader clocks and retirement', async t => {
  const previous = process.env.MANGO_PREVIOUS_DIST;
  assert.ok(previous, 'Supply the unmodified e00c5f2c dist');
  await checkWelcomeOverlap(t, previous);
});
