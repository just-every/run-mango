import { z } from 'zod'
import type { Platform } from '@/core/shared/platform'
import { effectiveRole } from '../auth/product-roles'
import { newsletterComparison } from '../insights/newsletter-comparison'
import { reportOperators } from '../insights/report-authority'
import { senderWriteAuthority, senderWriteGuard } from '../settings/sender-authority'
import type { ArchiveEntry } from './zip-reader'

export const newsletterCopiesPath = 'reports/newsletter-copies-v1.json'
const path = newsletterCopiesPath
const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)
const utc = z.iso.datetime({ precision: 3 })
export const overlapInput = z.strictObject({
  campaignId: id, revisionId: id, group: z.enum(['total', 'sample', 'remainder']),
  from: utc, to: utc, archiveSha256: z.string().regex(/^[a-f0-9]{64}$/),
  source: id, outsideCampaignId: id,
}).refine(input => input.from < input.to)
type Input = z.infer<typeof overlapInput>

// Tuples avoid duplicate JSON keys. One source account, outside campaign and
// declared period apply to every copy. Never derive a copy from engagement.
const email = z.email().max(254).toLowerCase()
const instant = z.iso.datetime({ offset: true }).regex(/T\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/)
  .refine(value => !value.endsWith('-00:00') && Number.isFinite(Date.parse(value)))
const copy = z.tuple([id, z.literal('email'), email, instant, z.enum(['accepted', 'rejected', 'unknown'])])
const report = z.tuple([id, id, utc, utc, z.int().nonnegative(), z.array(z.unknown()).max(5000)])

function compare(text: string, input: Input, createdAt: number, frozen: Set<string>) {
  const [source, campaign, start, end, expected, rows] = report.parse(JSON.parse(text))
  if (source !== input.source || campaign !== input.outsideCampaignId || start >= end || Date.parse(end) > createdAt) return null

  // Resolve copy identity across the entire file BEFORE filtering by time or
  // disposition. Even a conflicting row outside the window invalidates a copy.
  const copies = new Map<string, z.infer<typeof copy> | null>()
  for (const value of rows) {
    const row = copy.parse(value)
    const prior = copies.get(row[0])
    if (prior === undefined) copies.set(row[0], row)
    else if (JSON.stringify(prior) !== JSON.stringify(row)) copies.set(row[0], null)
  }
  const from = Date.parse(input.from), to = Date.parse(input.to)
  const periodStart = Date.parse(start), periodEnd = Date.parse(end)
  const matched = new Set<string>()
  let acceptedCopies = 0, matchedCopies = 0, unresolvedCopies = 0
  for (const row of copies.values()) {
    if (!row) { unresolvedCopies++; continue }
    const [, , destination, time, disposition] = row
    const at = Date.parse(time)
    if (at < periodStart || at >= periodEnd || disposition === 'unknown') {
      unresolvedCopies++
      continue
    }
    if (disposition !== 'accepted' || at < from || at >= to) continue
    acceptedCopies++
    if (frozen.has(destination)) {
      matched.add(destination)
      matchedCopies++
    }
  }
  return {
    status: matched.size ? 'observed' : 'unknown',
    coverage: !copies.size || start > input.from || end < input.to || expected !== copies.size || unresolvedCopies ? 'partial' : 'as-declared',
    period: { from: start, to: end, expectedCopies: expected, distinctCopies: copies.size, unresolvedCopies },
    acceptedCopies, matchedCopies, frozen: frozen.size, matchedRecipients: matched.size,
    unresolvedRecipients: frozen.size - matched.size,
    note: 'Recorded outside acceptance only. Coverage is self-reported. No inference of earlier knowledge, delivery or permission. Zero never clears a send.',
  }
}

export async function outsideOverlap(platform: Platform, request: Request, operatorId: string,
  archiveId: string, input: Input, original: (path: string, ordinal: number) => Promise<ArchiveEntry | null>) {
  const db = platform.database.$client
  const session = await senderWriteAuthority(platform, request, operatorId)
  // Raw reports can mention people outside the import plan. Conservatively
  // retire the whole read after any erasure, including across portable restore.
  const current = () => db.prepare(`
    SELECT e.ordinal, e.sha256, e.size, a.created_at, a.applied_at
    FROM move_in_archives a JOIN move_in_archive_entries e ON e.archive_id=a.id
    WHERE a.id=? AND a.sha256=? AND a.state='applied' AND a.applied_at IS NOT NULL AND a.undone_at IS NULL
      AND e.path=? AND e.part='raw:reports' AND e.size BETWEEN 1 AND 1048576
      AND EXISTS (SELECT 1 FROM move_in_archive_chunks WHERE archive_id=a.id)
      AND (SELECT count(*) FROM move_in_content WHERE archive_id=a.id AND kind='history'
        AND state='imported' AND source_campaign_id=?)=1
      AND NOT EXISTS (SELECT 1 FROM audience_erasures WHERE state='pending')
      AND NOT EXISTS (SELECT 1 FROM lifecycle_audit_entries WHERE entity_type='contact'
        AND action='erased' AND occurred_at>=a.created_at)
      AND NOT EXISTS (SELECT 1 FROM bs_settings WHERE stopped=1)
      AND ${senderWriteGuard}
      AND EXISTS (SELECT 1 ${reportOperators} WHERE n.id=? AND n.status='active' AND ${effectiveRole} IN ('owner','admin'))`)
    .bind(archiveId, input.archiveSha256, path, input.outsideCampaignId,
      session.sessionId, operatorId, session.version, Date.now(), operatorId)
    .first<{ ordinal: number; sha256: string; size: number; created_at: number; applied_at: number }>()
  const evidence = await current()
  if (!evidence) return null
  const entry = await original(path, evidence.ordinal)
  if (!entry?.text || entry.sha256 !== evidence.sha256 || entry.size !== evidence.size) return null

  const { campaignId, revisionId, group } = input
  const [issue] = await newsletterComparison(platform.database, [{ campaign_id: campaignId, revision_id: revisionId }])
  if (!issue?.approved_at || !issue.total.frozen || issue.total.frozen > 5000) return null
  const target = group === 'total' ? issue.total : issue.subject_test?.[group]
  if (!target?.frozen) return null

  // Only the destination frozen at approval counts. A later merge or edit
  // cannot substitute the current address or move a row between groups.
  const { results } = await db.prepare(`
    SELECT r.destination, r.subject_test_variant variant FROM recipient_steps r
    JOIN campaign_revisions v ON v.id=r.revision_id AND v.campaign_id=r.campaign_id
    JOIN campaign_steps s ON s.id=r.step_id AND s.revision_id=v.id AND s.channel=r.channel
    WHERE r.campaign_id=? AND r.revision_id=? AND r.channel='email'
      AND v.state='approved' AND v.message_category='newsletter' AND v.approved_at=?
    LIMIT 5001`).bind(campaignId, revisionId, Date.parse(issue.approved_at))
    .all<{ destination: string; variant: number | null }>()
  if (results.length !== issue.total.frozen) return null
  const destinations = results.map(row => email.parse(row.destination))
  if (new Set(destinations).size !== results.length) return null
  const frozen = new Set(destinations.filter((_, index) =>
    group === 'total' || (results[index].variant !== null) === (group === 'sample')))
  if (frozen.size !== target.frozen) return null
  const counts = compare(entry.text, input, evidence.created_at, frozen)
  if (!counts || (await current())?.sha256 !== evidence.sha256) return null
  return { ...input, ...counts, archiveId, entrySha256: evidence.sha256, format: 'newsletter-copies-v1',
    appliedAt: new Date(evidence.applied_at).toISOString(), version: issue.version, approvedAt: issue.approved_at,
    observedAt: new Date().toISOString() }
}
