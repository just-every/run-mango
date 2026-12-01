import type { ProductConfig } from '@/core/shared/product-config';

export const productConfig: ProductConfig = {
  productName: 'Fernleaf Field Services',
  organizationName: 'Fernleaf Field Services',
  landingSummary: 'Seasonal grounds care and service updates from our Portland crews.',
  showPoweredByCredit: true,
  storeTimezone: 'America/Los_Angeles',
  readerSignup: {
    heading: 'Get Fernleaf Field Notes',
    intro: 'Get seasonal grounds-care tips and weather-related service updates from our Portland crews.',
    confirmationText: 'Confirm that you want to receive Fernleaf Field Notes by email.',
    accentColor: '#B5CCA0',
  },
  audiencePropertyColumns: ['service_crew'],
};
