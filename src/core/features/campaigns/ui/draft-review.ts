import { useEffect, useRef } from 'react';
import type { ApprovalBlocker, CampaignDetail, Revision } from '@/core/app/client/lib/types';
import { requestJson } from '@/core/app/client/lib/api';
import { toDraftComposition, type DraftComposition } from './draft-composition';
import { derivedTextLayout, normalizeAuthoredContent } from '../authoring-content';

export type ReviewData = CampaignDetail & { blockers: ApprovalBlocker[]; secondPersonApproval:boolean; approvalRestriction?:string };
export type DraftReview = ReviewData & { revision: Revision };
export type SaveReply = {
  savedAt?: number;
  revision?: Pick<Revision, 'id' | 'campaignId'>;
  review?: ReviewData;
  checksRefreshed?: boolean;
  error?: string;
  detail?: string;
  fields?: unknown;
  fieldErrors?: unknown;
  issues?: unknown;
};
const isRecordList = (rows: unknown) => Array.isArray(rows) && rows.every(row => row && typeof row === 'object' && !Array.isArray(row));

// The transport also returns an empty object for an unreadable body. Never
// replace the editor with a partial review or one for a different draft.
export function isDraftReview(value: ReviewData | undefined, previous: Revision, campaign: CampaignDetail['campaign']): value is DraftReview {
  const saved = value?.revision;
  return !!value && !!saved && value.campaign?.id === campaign.id && value.campaign.state === campaign.state
    && value.campaign.activeRevisionId === campaign.activeRevisionId
    && saved.campaignId === previous.campaignId && saved.id === previous.id && saved.version === previous.version && saved.state === 'draft'
    && typeof saved.updatedAt === 'string' && Date.parse(saved.updatedAt) >= Date.parse(previous.updatedAt)
    && [saved.name, saved.emailSubject, saved.preheader, saved.emailBody, saved.emailText, saved.smsBody, saved.smsSender,
      saved.senderName, saved.fromEmail, saved.replyToEmail, saved.physicalAddress, saved.inclusionRuleJson, saved.exclusionRulesJson, saved.messageCategory]
      .every(field => typeof field === 'string')
    && typeof saved.trackingEnabled === 'boolean'
    && isRecordList(value.links) && value.links.every(link => link.revisionId === saved.id
      && typeof link.label === 'string' && typeof link.destinationUrl === 'string')
    && isRecordList(value.steps) && value.steps.every(step => step.revisionId === saved.id
      && [step.channel, step.timezone, step.scheduledAt, step.sendByAt, step.whyThisTime].every(field => typeof field === 'string'))
    && isRecordList(value.blockers) && isRecordList(value.audienceChannelCounts)
    && isRecordList(value.checks ?? []) && isRecordList(saved.stepSettings ?? []) && typeof value.secondPersonApproval === 'boolean';
}

export function sameDraft(left: DraftReview, right: DraftReview) {
  return left.revision.updatedAt === right.revision.updatedAt
    && JSON.stringify(toDraftComposition(left.revision, left.links, left.steps))
      === JSON.stringify(toDraftComposition(right.revision, right.links, right.steps));
}

// A check is a read, never a refresh of the mounted editor. Only a deliberate
// choice or a confirmed, still-current write can replace the working copy.
async function readReview(base: DraftReview, minimum: number) {
  const {status, data} = await requestJson<ReviewData>(`/api/campaigns/${base.campaign.id}/review`, {
    cache: 'no-store', signal: AbortSignal.timeout(30_000),
  });
  if (status !== 200 || !isDraftReview(data, base.revision, base.campaign)
    || Date.parse(data.revision.updatedAt) < minimum) return;
  return data;
}

// Another tab may finish a save while a review answer is in transit.
// A notification invalidates that read only. It carries no words, never
// authorizes a write, and is optional: the server always checks the stamp.
export function useDraftReads(campaignId: string) {
  const channel = useRef<BroadcastChannel | null>(null);
  const changes = useRef(0);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const updates = new BroadcastChannel(`mango-draft-${campaignId}`);
    channel.current = updates;
    updates.onmessage = () => { changes.current++; };
    return () => {
      channel.current = null;
      updates.close();
    };
  }, [campaignId]);

  const readSavedDraft = async (base: DraftReview, minimum: number) => {
    // Allow one fresh read if another tab raced this one. If edits keep
    // arriving, leave the working copy alone and ask the operator to check.
    for (let attempt = 0; attempt < 2; attempt++) {
      const before = changes.current;
      const review = await readReview(base, minimum);
      if (!review || before === changes.current) return review;
      minimum = Date.parse(review.revision.updatedAt);
    }
  };
  return {readSavedDraft, notifySave: () => channel.current?.postMessage(null)};
}

// Show the exact text this save would produce, including missing links and
// the managed footer. Invalid markup still gets the normal server errors.
export function proposedPlainText(emailBody: string, links: DraftComposition['links']) {
  try {
    return normalizeAuthoredContent({emailBody, links}).emailText;
  } catch {
    return;
  }
}

export function plainTextReplacement(previous: Revision, draft: DraftComposition) {
  if (derivedTextLayout(previous.emailBody, previous.emailText)) return;
  const next = proposedPlainText(draft.emailBody, draft.links);
  return next !== previous.emailText ? next : undefined;
}
