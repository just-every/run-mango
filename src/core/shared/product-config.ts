export interface ProductConfig {
  storeTimezone: string;
  productName: string;
  organizationName: string;
  landingSummary: string;
  showPoweredByCredit: boolean;
  readerSignup?: {
    heading: string;
    intro: string;
    confirmationText: string;
    accentColor: `#${string}`;
  };
  audiencePropertyColumns?: readonly string[];
}

export function readerSignupAccent(config: ProductConfig) {
  const accent = config.readerSignup?.accentColor;
  return accent && /^#[0-9a-f]{6}$/i.test(accent) ? accent : undefined;
}
