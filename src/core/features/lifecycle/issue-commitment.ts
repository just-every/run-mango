import type { NativeBatch } from '../agent-door/native-batch'
import { sha256 } from './digest'
import { messageRendererVersion } from '../campaigns/message-content'
import type { CampaignRevisionSnapshot, FrozenCandidate } from './types'

/** One reviewed selection. Dates must retain their instants, and replacing a
 * reader with another must change the review even if the count is unchanged. */
export function issueReviewDigest(snapshot: CampaignRevisionSnapshot, candidates: FrozenCandidate[],
  openTracking: { enabled: boolean; generation: number }) {
  const { sourceTypesJson: _derived, ...revision } = snapshot.revision
  const readers = candidates.map(({ contactId, contactIdentityKey, channels }) =>
    [contactId, contactIdentityKey, channels.email] as const).sort(([a], [b]) => a.localeCompare(b))
  return sha256(JSON.stringify([messageRendererVersion, openTracking, revision, snapshot.draftAudienceId,
    snapshot.steps, snapshot.links, readers]))
}

export type IssueCommitment = {
  batch: NativeBatch
  id: string
  name: string
  operationId: string
  executionId: string
  delegationId?: string
  reviewMode?: string
  approvedBy: string[]
  audienceId: string
  reviewDigest: string
}
