import {independentSteps} from './agent-newsletter';
import {trackingJourney, prepareTrackingJourney} from './tracking-journey';
import {walk0 as report, walk1 as exportCsv} from './performance.flow';
import {test} from './runtime-fixture';

test("[REPORT-002][REPORT-003][RESULT-002][RESULT-003][RESULT-005] trace delivered links through commerce attribution, privacy settings and authorized CSV export", async ({browser, page, request}, info) => {
  test.setTimeout(900000);
  // Reports and exports reset the same store. Tracking has its own Worker
  // and needs its own cookies even though both origins use loopback.
  await independentSteps([
    ['Historical report and CSV export', async () => {
      await report({page, request});
      await exportCsv({page, request});
    }],
    ['Tracked delivery and attribution', async () => {
      const context = await browser.newContext();
      try {
        await trackingJourney(await context.newPage(), info, await prepareTrackingJourney());
      } finally {
        await context.close();
      }
    }],
  ]);
});
