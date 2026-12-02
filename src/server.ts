import { withDemo } from './vendor/base/demo/index.mjs';
import { createWorker } from './core/app/worker';
import { createWorkerPlatform } from './core/platform/worker-runtime';
import { seedDemo } from './demo';

import { withNewsletterFirstRun } from './core/features/audience/first-run';

export default withDemo(withNewsletterFirstRun(createWorker(createWorkerPlatform)), { seed: seedDemo });
