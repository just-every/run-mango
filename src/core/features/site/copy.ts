// The words in the shared header and footer. The owner's name, summary and credit toggle come from src/ext/config.ts.
export const siteCopy = {
  skip: 'Skip to content',
  nav: { label: 'Main', docs: 'Docs', source: 'GitHub', run: 'Run Mango', signIn: 'Sign in' },
  footer: {
    label: 'Footer',
    docs: 'Docs',
    contract: 'Roadmap',
    // The run site speaks for Mango itself; an installed Mango's footer names its owner (src/ext/config.ts).
    runSite: { name: 'Mango', summary: 'Free, open source newsletter software you run yourself.' },
    signIn: 'Operator sign-in',
    poweredBy: 'Powered by',
    creditLabel: 'runeditrun.com',
    partOf: 'Part of JustEvery',
  },
} as const;
