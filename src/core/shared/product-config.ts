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
  accentColor?: string;
  signupCopy?: { heading: string; introduction: string };
  audiencePropertyKeys?: readonly string[];
  defaultSendByLocalTime?: string;
}

export function defineProductConfig(config: ProductConfig): ProductConfig {
  if (config.accentColor !== undefined && !/^#[\da-f]{6}$/i.test(config.accentColor)) {
    throw new Error('productConfig.accentColor must be a six-digit hex colour.');
  }
  if (config.defaultSendByLocalTime !== undefined && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(config.defaultSendByLocalTime)) {
    throw new Error('productConfig.defaultSendByLocalTime must use 24-hour HH:mm.');
  }
  return config;
}

export function readerSignupAccent(config: ProductConfig) {
  const accent = config.readerSignup?.accentColor;
  return accent && /^#[0-9a-f]{6}$/i.test(accent) ? accent : undefined;
}
