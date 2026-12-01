export function approvalReviewLink(campaignId: string, revisionId: string, savedAt: number) {
  const query = new URLSearchParams({revisionId, savedAt:String(savedAt)});
  return `/app/campaigns/${encodeURIComponent(campaignId)}/review?${query}`;
}
