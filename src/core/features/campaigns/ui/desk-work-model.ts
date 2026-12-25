import type { CampaignListEntry } from '@/core/app/client/lib/types';
import { flowWords } from './flow-letter';
import { dispositionLabel } from './result-copy';

export type DeskGroupKey = 'waiting' | 'scheduled' | 'unclear' | 'sent';

/** One part of a row's meta line: text, or a date (`time`) between optional words. */
export type MetaPart = { text?: string; before?: string; time?: string; after?: string };

/** Everything has left, and the mail service gave no clear answer for some copies: neither still to come nor known to be sent. */
const unclear = (campaign: CampaignListEntry) => campaign.state === 'dispatching' && campaign.nextScheduledAt === null && campaign.unclearCopies > 0;
const members: Record<DeskGroupKey, (campaign: CampaignListEntry) => boolean> = {
  waiting: campaign => ['erasure-invalidated', 'draft'].includes(campaign.state),
  scheduled: campaign => ['paused', 'scheduled', 'dispatching'].includes(campaign.state) && !unclear(campaign),
  unclear,
  sent: campaign => campaign.state === 'completed',
};
const limits: Record<DeskGroupKey, number> = { waiting: 5, scheduled: 4, unclear: 3, sent: 3 };

const at = (value: string | null) => (value === null ? Infinity : Date.parse(value));
const lastSent = (row: CampaignListEntry) => Date.parse(row.lastOutcomeAt ?? row.updatedAt);

/** Stable sorts: ties keep the API order (newest edit first). Letters of a flow come last, so they never push an issue out of the short list. */
const orders: Record<DeskGroupKey, (a: CampaignListEntry, b: CampaignListEntry) => number> = {
  waiting: (a, b) => Number(b.state === 'erasure-invalidated') - Number(a.state === 'erasure-invalidated') || at(a.plannedAt) - at(b.plannedAt),
  scheduled: (a, b) => Number(b.state === 'paused') - Number(a.state === 'paused') || Number(Boolean(a.flow)) - Number(Boolean(b.flow)) || at(a.nextScheduledAt) - at(b.nextScheduledAt),
  unclear: (a, b) => lastSent(b) - lastSent(a),
  sent: (a, b) => lastSent(b) - lastSent(a),
};

export function deskGroup(key: DeskGroupKey, campaigns: CampaignListEntry[]) {
  const rows = campaigns.filter(members[key]).sort(orders[key]);
  return { rows: rows.slice(0, limits[key]), total: rows.length, overflow: rows.length > limits[key] };
}

export const pausedCampaigns = (campaigns: CampaignListEntry[]) => campaigns.filter(campaign => campaign.state === 'paused');

export const campaignChannels = (campaign: CampaignListEntry) => campaign.channels.map(channel => (channel === 'sms' ? 'SMS' : 'Email')).join(' · ') || 'No saved steps';

const outcomeWords = (campaign: CampaignListEntry) =>
  campaign.lastOutcome ? dispositionLabel({ disposition: campaign.lastOutcome, reason: campaign.lastSkipReason, count: 1 }) : null;

/** The pill's own rule (campaign-status-pill.tsx): a completed campaign reads Sent once something was handed off. */
export const handedOff = (campaign: CampaignListEntry) => ['handed-off', 'accepted', 'delivered', 'bounced'].includes(campaign.lastOutcome ?? '');

export function metaParts(key: DeskGroupKey, campaign: CampaignListEntry, passed: boolean): MetaPart[] {
  const channels: MetaPart = { text: campaignChannels(campaign) };
  const outcome = outcomeWords(campaign);
  if (key === 'waiting') {
    if (campaign.state === 'erasure-invalidated') return [channels];
    const drafted: MetaPart[] = campaign.draftedBy ? [{ text: `Drafted by ${campaign.draftedBy}` }] : [];
    return [...drafted, campaign.plannedAt ? { before: 'Planned ', time: campaign.plannedAt, after: passed ? ', passed' : '' } : { text: 'No send time yet' }, channels];
  }
  if (key === 'unclear') return [{ text: campaign.unclearCopies === 1 ? '1 copy may or may not have arrived' : `${campaign.unclearCopies.toLocaleString('en-US')} copies may or may not have arrived` },
    { time: campaign.lastOutcomeAt ?? campaign.updatedAt }, channels];
  if (key === 'scheduled') {
    if (campaign.flow) return [{ text: flowWords[campaign.flow].label }, { text: flowWords[campaign.flow].who }, channels];
    if (campaign.state === 'scheduled') return [campaign.nextScheduledAt ? { before: 'Next send ', time: campaign.nextScheduledAt } : { text: 'No upcoming send' }, channels];
    if (outcome) return [{ text: outcome }, { time: campaign.lastOutcomeAt ?? campaign.updatedAt }, channels];
    return [...(campaign.nextScheduledAt ? [{ before: 'Next send ', time: campaign.nextScheduledAt }] : []), channels];
  }
  return [...(outcome ? [{ text: outcome }] : []), { time: campaign.lastOutcomeAt ?? campaign.updatedAt }, channels];
}
