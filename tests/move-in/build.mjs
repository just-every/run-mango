import { buildFixture } from '../support/build-fixture.mjs';

// One immutable client and go-live Worker per Playwright process.
let build;
export const moveInBuild = () => build ??= buildFixture('move-in', './tests/go-live/worker.ts', true);
