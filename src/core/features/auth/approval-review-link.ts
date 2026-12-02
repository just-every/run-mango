export function approvalReviewLink(campaignId: string, revisionId: string, savedAt: number) {
  const query = new URLSearchParams({revisionId, savedAt:String(savedAt)});
  return `/app/campaigns/${encodeURIComponent(campaignId)}/review?${query}`;
}

export function approvalReviewReturnTo(url: URL) {
  const campaignId = /^\/app\/campaigns\/([a-z0-9-]{1,100})\/review$/i.exec(url.pathname)?.[1];
  const revisionId = url.searchParams.get('revisionId');
  const savedAt = url.searchParams.get('savedAt');
  if (campaignId && revisionId && /^[a-z0-9-]{1,100}$/i.test(revisionId) && savedAt && /^\d{1,15}$/.test(savedAt)) {
    return approvalReviewLink(campaignId, revisionId, Number(savedAt));
  }
}
