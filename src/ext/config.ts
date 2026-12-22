// Buyer-owned configuration. Example: set organizationName to your store name
// and landingSummary to the one line you want visitors to read in the landing page footer.
import branding from '@/branding.json' with { type: 'json' };
import { defineProductConfig } from '@/core/shared/product-config';

export const productConfig = defineProductConfig({
  // The starting value only. The owner's choice in Settings replaces it.
  storeTimezone: 'Australia/Brisbane',
  productName: branding.name,
  organizationName: 'Your store',
  landingSummary: 'Letters worth opening, sent only to readers who asked for them.',
  showPoweredByCredit: true,
});
