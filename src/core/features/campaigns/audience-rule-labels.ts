import type { InclusionRule } from '../lifecycle/rules';

type Predicate = InclusionRule['predicates'][number];
export const campaignActivityLabels = {
  sent: 'Was sent',
  delivered: 'Was delivered',
  clicked: 'Clicked',
  'did-not-click': 'Was sent and didn’t click',
  'clicked-link': 'Clicked a specific link',
} satisfies Record<NonNullable<Predicate['activity']>, string>;

export function campaignActivityLinkLabel(link: { sequence: number; label: string; revision: number }) {
  return `${link.sequence}. ${link.label.slice(0, 450)} (revision ${link.revision})`;
}

/** The editor and every summary use the same labels, including imported fields. */
export const audienceRuleFields = [
  ['contact', 'id', 'Contact ID'],
  ['contact', 'emailStatus', 'Email subscription status'],
  ['contact', 'smsStatus', 'SMS subscription status'],
  ['contact', 'displayName', 'Contact name'],
  ['contact', 'email', 'Email address'],
  ['contact', 'property', 'Contact property'],
  ['contact', 'tags', 'Tags'],
  ['contact', 'consent', 'Confirmed channel consent'],
  ['contact', 'topic', 'Confirmed topic consent'],
  ['contact', 'usState', 'US state'],
  ['contact', 'zip', 'US ZIP code'],
  ['contact', 'distanceMiles', 'Distance in miles from ZIP (Census area points)'],
  ['contact', 'clicked', 'Human click'],
  ['campaign', 'activity', 'Named campaign activity'],
  ['campaign', 'recentActivity', 'Recent campaign activity'],
  ['contact', 'paidMember', 'Paid topic member'],
  ['contact', 'rfmStage', 'RFM lifecycle stage'],
  ['contact', 'rfmRecencyDays', 'RFM days since last order'],
  ['contact', 'rfmRecencyScore', 'RFM recency score'],
  ['contact', 'rfmFrequency', 'RFM order frequency'],
  ['contact', 'rfmFrequencyScore', 'RFM frequency score'],
  ['contact', 'rfmMonetaryScore', 'RFM monetary score'],
  ['contact', 'rfmMonetaryMinor', 'RFM monetary value (minor currency units)'],
  ['order', 'count', 'Placed Order count'],
  ['order', 'boughtProductId', 'Bought product ID'],
  ['order', 'boughtCollectionId', 'Bought collection ID'],
  ['order', 'boughtCategory', 'Bought category'],
  ['order', 'productId', 'Purchased product ID'],
  ['order', 'total', 'Order total'],
  ['cart', 'productId', 'Cart product ID'],
  ['browsing', 'productId', 'Viewed product ID'],
] as const;

export function audienceRuleFieldLabel(predicate: Pick<Predicate, 'sourceType' | 'field'>): string {
  return audienceRuleFields.find(([source, field]) => source === predicate.sourceType && field === predicate.field)?.[2]
    ?? `${predicate.sourceType}: ${predicate.field}`;
}

export const audienceRuleComparisons = [
  ['eq', 'is'], ['neq', 'is not'], ['contains', 'contains'],
  ['gt', 'is greater than'], ['gte', 'is at least'], ['lt', 'is less than'],
  ['lte', 'is at most'], ['in', 'is one of'],
  ['on','is on'],['before','is before'],['after','is after'],['within_last','is within the last days'],['not_within_last','is not within the last days'],
] as const satisfies ReadonlyArray<readonly [Predicate['comparator'], string]>;
