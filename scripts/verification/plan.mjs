// Playwright positional arguments are regexes: select each whole declared path.
const filePattern = file => '(?:^|/)' + file.split('.').join(String.fromCharCode(92) + '.') + '$';
const pnpm = (name, args) => ({ name, command: 'pnpm', args });
export const configs = {
  main: 'playwright.config.js',
  'local-start': 'scripts/verification/local-start.config.mjs',
  'local-start-slow': 'tests/local-start/config.js',
  'newsletter-ui': 'tests/newsletter-ui/playwright.config.js',
  'campaign-results': 'tests/campaign-results/playwright.config.js',
  'go-live': 'tests/go-live/playwright.config.js',
  'move-in': 'tests/move-in/playwright.config.js',
};
export const stageNames = ['static', ...Object.keys(configs)];
const slowLocalFiles = ['local.journey.ts'];
export const mainFixtureFiles = ['docs.spec.ts', 'rendering.spec.ts'];
export function playwrightSelection(stage, files) {
  return ['--config', configs[stage], ...(files ?? (stage === 'local-start-slow' ? slowLocalFiles : [])).map(filePattern)];
}
const member = (stage, files) => ({name: stage, stage, files});
// Whole journeys stay together. Two workers use separate installations;
// migrations and commands inside each installation remain ordered.
export const packs = [
  // Keep main's newer safety journeys without extending the candidate's slow packs.
  {name:'retained-authoring',timeout:30,members:[member('main',['campaign-authoring/canonical-save.spec.ts','campaign-authoring/local-images.spec.ts','campaign-assets.spec.ts']),member('go-live',['managed-mail.journeys.ts','signup-forms.journeys.ts','shared-kiosk.journeys.ts','opt-out-reasons.journeys.ts','global-holdout.journeys.ts','sponsorships.journeys.ts'])]},
  {name:'retained-data',members:[member('main',['audience-import/erasure.spec.ts','audience-import/privacy-portability.spec.ts','audience-import/signup-security.spec.ts','audience-import/signup-reservation-clock.spec.ts','portability/privacy.spec.ts']),member('local-start',['retained-archive.journey.ts'])]},
  {name:'phone',members:[member('newsletter-ui')]},
  {name:'authoring',timeout:30,members:[member('main',['campaign-authoring/browser.spec.ts','campaign-authoring/step-deadline.spec.ts','campaign-authoring/design-import.spec.ts','campaign-authoring/design-generation.spec.ts']),member('go-live',['brand-kit.journeys.ts','content-checks.journeys.ts','woocommerce.journeys.ts','resend-delivery.journeys.ts','scheduler.journeys.ts','flow-starters.journeys.ts','recipient-local.journeys.ts'])]},
  {name:'identity-data',members:[member('main',['audience-controls/segments.spec.ts','audience-import/signup.spec.ts','docs.spec.ts','rendering.spec.ts','production-entry.spec.ts','shopify/connection.spec.ts','proposals-decision/decision-routes.spec.ts','proposals-decision/content-editing.spec.ts','proposals-decision/owner-control.spec.ts','proposals-decision/forecast-provenance.spec.ts','proposals-decision/grounding-citations.spec.ts','audience-import/referrals.spec.ts','audience-controls/selection-csv.spec.ts']),member('local-start',['editor.journey.ts'])]},
  {name:'portability',members:[member('main',['portability.spec.ts'])]},
  {name:'native',members:[member('local-start',['authority.journey.ts','command-data.journey.ts']),member('go-live',['mailbox-provider.journeys.ts','embed-origin.journeys.ts','signup-popup.journeys.ts','landing-signup.journeys.ts','referral-link.journeys.ts','signup-guide.journeys.ts'])]},
  // The whole stage needs 12 to 15 minutes, so the usual 15-minute limit cut it off. The two authoring packs run close to it.
  {name:'reports',timeout:30,members:[member('campaign-results')]},
  {name:'move-in',members:[member('move-in'),member('go-live',['personalisation.journeys.ts','open-estimates.journeys.ts','ordinary-images.journeys.ts'])]},
  {name:'campaigns',members:[member('go-live',['go-live.journeys.ts','contact-links.journeys.ts','subscriber-preferences.journeys.ts','presend-checks.journeys.ts','typed-tests.journeys.ts','campaign-calendar.journeys.ts','recurrence.journeys.ts'])]},
  {name:'delivery',members:[member('go-live',['delivery.journeys.ts','delivery-recovery.journeys.ts','multistep.journeys.ts','subject-test.journeys.ts'])]},
  {name:'connections',members:[member('go-live',['source-freshness.journeys.ts','roles.journeys.ts','campaign-approval-policy.journeys.ts','sync-integrations.journeys.ts'])]},
];

export function options(args, env = {}) {
  const result = {stage:env.MANGO_VERIFY_STAGE, shard:env.MANGO_VERIFY_SHARD, files:env.MANGO_VERIFY_FILES ? JSON.parse(env.MANGO_VERIFY_FILES) : undefined, testsOnly:false};
  for(let index=0;index<args.length;index++) {
    const flag=args[index];
    if(flag==='--help')result.help=true;
    else if(flag==='--tests-only')result.testsOnly=true;
    else if(flag==='--stage'||flag==='--shard')result[flag.slice(2)]=args[++index];
    else throw new Error(`Unknown verification option: ${flag}`);
  }
  if(result.stage&&!stageNames.includes(result.stage))throw new Error(`Unknown verification stage: ${result.stage}`);
  if(result.testsOnly&&result.stage)throw new Error('--tests-only cannot select a stage.');
  if(result.shard&&!/^([1-9]\d*)\/([1-9]\d*)$/.test(result.shard))throw new Error('Shard must be i/n.');
  return result;
}
export function verificationGroups({stage,shard,files,testsOnly}, cpuBudget) {
  const browser=(stage,files,shard)=>({
    ...pnpm(stage,['exec','playwright','test',...playwrightSelection(stage,files),`--workers=${['main','go-live','campaign-results','move-in','local-start'].includes(stage)?Math.min(2,cpuBudget):1}`,'--reporter=list,./scripts/verification/reporter.mjs',...(shard?[`--shard=${shard}`]:[])]),timingRequired:true,
  });
  const staticGroups=[
    [{name:'command-contract',command:process.execPath,args:['node_modules/@runeditrun/rer/bin/rer.mjs','check','--profile','first-party']},pnpm('source',['run','source:check'])],
    [pnpm('typecheck',['run','typecheck']),pnpm('build',['run','build'])],
    [pnpm('integration',['run','integration:check']),{name:'test-budget',command:process.execPath,args:['scripts/verification/test-budget.mjs']}],
  ];
  if(stage==='static')return staticGroups;
  if(stage)return [[browser(stage,files,shard)]];
  const routine = [
    // The other main files own their native runtimes. Starting the shared
    // Worker before them adds memory pressure across the whole main suite.
    [{ ...browser('main'), env: { MANGO_MAIN_STANDALONE: '1' } }],
    [{ ...browser('main', mainFixtureFiles), name: 'main-documents', env: { MANGO_MAIN_STANDALONE: '0', MANGO_NO_FIXTURE_SERVER: '0' } }],
    ...Object.keys(configs).filter(name => name !== 'main' && name !== 'local-start-slow').map(name => [browser(name)]),
  ];
  return [...(testsOnly ? [] : staticGroups), ...routine];
}
export function matrix(tier) {
  if(!['push','slow','all'].includes(tier))throw new Error('Matrix tier must be push, slow or all.');
  const slow={name:'local-start-slow',members:[member('local-start-slow',slowLocalFiles)]};
  return {include:(tier==='push'?packs:tier==='slow'?[slow]:packs.map(row=>row.name==='native'?{...row,members:[...row.members,...slow.members]}:row)).map(row=>({...row,browser:true,timeout:tier==='all'&&row.name==='native'?30:row.timeout??15}))};
}
