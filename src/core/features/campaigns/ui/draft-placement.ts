import { createContext } from 'react';
import { requestJson } from '@/core/app/client/lib/api';
import type { Revision } from '@/core/app/client/lib/types';
import { authoredBody, authoredLinks } from '../authoring-content';
import { toDraftComposition, type DraftComposition } from './draft-composition';
import type { DraftReview } from './draft-review';

export type BlockChoice = { id: string; version: number; name: string };
export const DraftPlacement = createContext<{
  blocked: boolean;
  insert: (block: BlockChoice) => Promise<{saved: true} | {error: string} | undefined>;
} | null>(null);

export function hasPlacementList(review: DraftReview) {
  const ids = review.revision.reusableBlockIds;
  return Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.length > 0);
}

type PlacementReply = {
  target?: { kind: string; id: string };
  savedAt?: number;
  emailBody?: string;
  error?: string;
  detail?: string;
};

export async function placeDraftBlock(block: BlockChoice, revision: Revision, emailBody: string) {
  const savedAt = Date.parse(revision.updatedAt);
  const {status, data} = await requestJson<PlacementReply>(`/api/reusable-email-blocks/${block.id}/place`, {
    method: 'POST', signal: AbortSignal.timeout(60_000),
    body: JSON.stringify({
      version: block.version, target: {kind: 'campaign', id: revision.id},
      savedAt, emailBody: authoredBody(emailBody),
    }),
  });
  if (status === 200 && !data?.error && data?.target?.kind === 'campaign' && data.target.id === revision.id
      && typeof data.savedAt === 'number' && Number.isSafeInteger(data.savedAt) && data.savedAt > savedAt
      && typeof data.emailBody === 'string') {
    return {kind: 'written' as const, savedAt: data.savedAt, emailBody: data.emailBody};
  }
  if (status === 409 && data?.error === 'stale_revision') return {kind: 'changed' as const};
  if ([400, 403, 409].includes(status) && typeof data?.error === 'string' && data.savedAt === undefined) {
    return {kind: 'refused' as const, detail: typeof data.detail === 'string' ? data.detail : 'The block could not be inserted.'};
  }
  return {kind: 'uncertain' as const};
}

// The saved body, plain text and embedded links travel together. Keep an
// unrelated edit only if its original field is still current. If two people
// changed the same setting, offer the ordinary full comparison instead.
export function withSavedBody(previous: DraftComposition, working: DraftComposition, current: DraftReview) {
  const saved = toDraftComposition(current.revision, current.links, current.steps);
  const {emailBody, emailText, links, ...other} = working;
  for (const field of Object.keys(other) as (keyof typeof other)[]) {
    const edit = JSON.stringify(other[field]);
    if (edit === JSON.stringify(previous[field]) || edit === JSON.stringify(saved[field])) continue;
    if (JSON.stringify(previous[field]) !== JSON.stringify(saved[field])) return;
    Object.assign(saved, {[field]: other[field]});
  }
  const present = new Set([...authoredLinks(emailBody), ...saved.links].map(link => link.destinationUrl));
  saved.links.push(...links.filter(link => !present.has(link.destinationUrl)));
  return saved;
}
