import {independentSteps} from './agent-newsletter';
import {test} from './runtime-fixture';
import {walk1 as outcomes,walk4 as cancellation} from './results.flow';
import {walk0 as costs} from './costs.flow';
import {walk0 as archive} from './archive.flow';
import {walk0 as followup} from './followup.flow';

test('[CAMP-001][CAMP-009][RESULT-001][RESULT-004][RESULT-007][CAMP-016][PUB-001][SEG-003][REPORT-004] inspect outcomes, cancel queued work, publish archives and follow up from recorded engagement',async({browser,request,playwright},info)=>{
  test.setTimeout(600000);
  const run = async (phase, control = request) => {
    const context = await browser.newContext({viewport:{width:1440,height:1000}});
    try {
      await phase({page:await context.newPage(),request:control,browser},info);
    } finally {
      await context.close();
    }
  };
  // Only costs boots a separate Worker. Keep every reset of the results
  // installation in order and use Playwright HTTP for its control requests.
  await independentSteps([
    ['Campaign results', async () => {
      for (const phase of [outcomes,cancellation,archive,followup]) await run(phase);
    }],
    ['External costs', async () => {
      const control = await playwright.request.newContext();
      try {
        await run(costs, control);
      } finally {
        await control.dispose();
      }
    }],
  ]);
});
