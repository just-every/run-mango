export const signupCopyTest = {
  id: 'newsletter-headline-v1',
  headlines: {a: 'Get the newsletter', b: 'Get our news in your inbox'},
  confidence: 0.95,
  power: 0.8,
  minimumEffect: 0.05,
  outcomeDays: 7,
} as const;

export type SignupCopyVariant = keyof typeof signupCopyTest.headlines;
