import { defineProductConfig } from '@/core/shared/product-config';

export const productConfig = defineProductConfig({
  productName: 'Juniper Legal',
  organizationName: 'Juniper Legal',
  landingSummary: 'Practical Ontario employment law updates from our Toronto team.',
  showPoweredByCredit: false,
  accentColor: '#9BC5AA',
  signupCopy: {
    heading: 'Get Ontario employment law updates',
    introduction: 'Read practical updates on workplace policies, terminations and accommodations from Juniper Legal. The newsletter provides general information.',
  },
  audiencePropertyKeys: ['newsletter_interests'],
  storeTimezone: 'America/Toronto',
  defaultSendByLocalTime: '17:00',
});
