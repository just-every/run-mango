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
