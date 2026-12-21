import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkWelcomeOverlap, checkWelcomeReturn } from './fixtures/welcome-overlap.mjs';

test('isolated return to signed v0.5.38 retains reader clocks and retirement', async t => {
  const previous = process.env.MANGO_PREVIOUS_DIST;
  assert.ok(previous, 'Supply the unmodified signed v0.5.38 dist (fc571af5bc8d05bcb5229ef4163d696e9c2822fd)');
  await checkWelcomeOverlap(t);
  await checkWelcomeReturn(t, previous);
});
