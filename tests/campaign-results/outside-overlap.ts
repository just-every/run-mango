import { expect } from '@playwright/test'
import { zip } from '../move-in/archive'

const unavailable = { status: 'unavailable', matchedRecipients: null }

async function applyArchive({ api, ownerForm }, bytes: Uint8Array) {
  async function upload(path, fingerprint?) {
    const form = new FormData()
    form.set('archive', new File([bytes], 'garden.zip', { type: 'application/zip' }))
    if (fingerprint) form.set('fingerprint', fingerprint)
    const response = await ownerForm('/api/audience/' + path, form)
    expect(response.status).toBe(200)
    return response.json()
  }
  const preview = await upload('archive-preview')
  let { archive } = await upload('archives', preview.fingerprint)
  const root = '/api/audience/archives/' + archive.id
  while (archive.state === 'applying') archive = (await api(root + '/continue', 'POST', {})).archive
  expect(archive.state).toBe('applied')
  return { root, archive }
}

async function recoverComparison(site, original) {
  const path = '/api/audience/archives'
  const later = async (index: number) => (await applyArchive(site, zip([
    { name: 'emails.csv', data: 'campaign_id,subject,total_sent\nlater-' + index + ',Market,2' },
  ]))).archive.id
  const newer = []
  for (let i = 1; i <= 49; i++) newer.unshift(await later(i))
  const full = await site.api(path)
  expect(full.archives.at(-1).id).toBe(original.archiveId)
  newer.unshift(await later(50))
  const first = await site.api(path)
  expect(first.archives.map(row => row.id)).toEqual(newer)
  expect(typeof first.nextCursor).toBe('string')
  expect(full.nextCursor).toBeNull()

  // A new arrival between requests must not shift the boundary.
  await later(51)
  const older = path + '?cursor=' + encodeURIComponent(first.nextCursor)
  expect((await site.request(site.origin + older)).status).toBe(401)
  expect((await site.read(older + 'x')).status).toBe(400)
  expect((await site.read(older + '&cursor=again')).status).toBe(400)
  const page = await site.api(older)
  expect(page.nextCursor).toBeNull()
  expect(page.archives).toHaveLength(1)
  const [found] = page.archives
  expect(found).toMatchObject({ id: original.archiveId, state: 'applied', sha256: original.archiveSha256,
    appliedAt: Date.parse(original.appliedAt), undoneAt: null })
  const root = path + '/' + found.id
  const detail = await site.api(root)
  expect(detail.archive).toEqual(found)
  expect(detail.entries).toContainEqual(expect.objectContaining({
    path: 'reports/newsletter-copies-v1.json', sha256: original.entrySha256,
  }))
  // A renamed report still names this application and its exact entry.
  const report = await (await site.read(root + '/report')).text()
  expect(report).toContain(found.id)
  expect(report).toContain(original.entrySha256)
  const { campaignId, revisionId, group, source, outsideCampaignId, from, to } = original
  const recovered = overlapReport(site.ownerForm, root, {
    campaignId, revisionId, group, source, outsideCampaignId, from, to, archiveSha256: found.sha256,
  })
  expect(await recovered.read()).toEqual({ ...original, observedAt: expect.any(String) })
  return older
}

function overlapReport(ownerForm, root: string, body) {
  const path = root + '/newsletter-overlap'
  const read = async (changes = {}) => {
    const response = await ownerForm(path, JSON.stringify({ ...body, ...changes }))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const answer = await response.json()
    expect(JSON.stringify(answer)).not.toMatch(/@|copy-[12]|example\.test|recipient_step|contactId/)
    return answer
  }
  return { root, path, body, read }
}

async function checkSelectors(site, inside, at: string, reader: string) {
  expect(await inside.read({ from: at })).toMatchObject({ matchedRecipients: 1 })
  expect(await inside.read({ to: at })).toMatchObject({ status: 'unknown', acceptedCopies: 0 })
  expect(await inside.read({ source: 'another' })).toEqual(unavailable)
  expect(await inside.read({ outsideCampaignId: 'another' })).toEqual(unavailable)
  expect(await inside.read({ revisionId: inside.body.campaignId })).toEqual(unavailable)
  expect(await inside.read({ archiveSha256: '0'.repeat(64) })).toEqual(unavailable)
  expect((await site.ownerForm(inside.path, JSON.stringify({ ...inside.body, email: reader }))).status).toBe(400)
  expect((await site.request(site.origin + inside.path, { method: 'POST' })).status).toBe(401)
}

async function withdrawArchive({ api, ownerForm }, inside) {
  const undo = await ownerForm(inside.root + '/undo', '{}')
  const result = await undo.json()
  expect(undo.status, result.code ?? result.error).toBe(200)
  let { archive } = result
  expect(await inside.read()).toEqual(unavailable)
  while (archive.state === 'undoing') archive = (await api(inside.root + '/continue', 'POST', {})).archive
  expect(archive.state).toBe('undone')
  expect(await inside.read()).toEqual(unavailable)
}

async function eraseClicker(api, clicker: string, swapped, partial) {
  const { contacts } = await api('/api/contacts/search?address=' + encodeURIComponent(clicker))
  let { receipt } = await api('/api/contacts/' + contacts[0].id, 'DELETE')
  while (receipt.state === 'pending') receipt = (await api('/api/audience/erasures/' + receipt.reference + '/resume', 'POST')).receipt
  expect(receipt.state).toBe('complete')
  expect(await swapped.read()).toEqual(unavailable)
  expect(await partial.read()).toEqual(unavailable)
}

// Keep the history, click and declared count fixed while varying the silent copy.
export async function compareOutsideCopies(site, issue, reader: string) {
  const { campaign_id: campaignId, revision_id: revisionId } = issue
  const { api, ownerForm } = site
  const before = await site.evidence(issue)
  expect(before).toMatchObject({ atApproval: 4, steps: [{ checked: 0 }] })

  const decision = Date.now()
  const ago = hours => new Date(decision - hours * 3600000).toISOString()
  const from = ago(24), to = ago(0), at = ago(6)
  const selector = { campaignId, revisionId, group: 'total', from, to, source: 'garden', outsideCampaignId: 'spring' }
  const clicker = 'clicker@example.test'
  const clicked = ['copy-1', 'email', clicker, at, 'accepted']
  const zoned = ago(11).replace('Z', '-05:00') // Same instant as at, six hours before the decision.
  const silent = ['copy-2', 'email', reader, zoned, 'accepted']
  const outside = ['copy-2', 'email', 'outside@example.test', zoned, 'accepted']

  async function importEvidence(rows?: string[][], start = from, actor = clicker) {
    const bytes = zip([
      { name: 'non-subscribed.csv', data: 'Email Address\n' + actor },
      { name: 'emails.csv', data: 'campaign_id,subject,total_sent\nspring,Market,2' },
      { name: 'reports/granular_activity/events.csv', data: 'campaign_id,email,action,timestamp,url\n' +
        'spring,' + actor + ',click,' + ago(5) + ',https://shop.example.test/market' },
      ...(rows ? [{ name: 'reports/newsletter-copies-v1.json', data: JSON.stringify(['garden', 'spring', start, to, 2, rows]) }] : []),
    ])
    const { root, archive } = await applyArchive(site, bytes)
    expect(archive).toMatchObject({ state: 'applied', summary: { engagement: { rows: 1, imported: 1 } } })
    return overlapReport(ownerForm, root, { ...selector, archiveSha256: archive.sha256 })
  }

  const inside = await importEvidence([clicked, silent])
  const positive = await inside.read()
  expect(positive).toMatchObject({ ...inside.body, status: 'observed', coverage: 'as-declared', frozen: 4,
    acceptedCopies: 2, matchedRecipients: 1, matchedCopies: 1, unresolvedRecipients: 3 })
  expect(Date.parse(positive.observedAt)).toBeGreaterThanOrEqual(decision)

  async function groups() {
    const sample = await inside.read({ group: 'sample' })
    const rest = await inside.read({ group: 'remainder' })
    expect([sample.frozen, rest.frozen, sample.matchedRecipients + rest.matchedRecipients]).toEqual([2, 2, 1])
    return [sample.matchedRecipients, rest.matchedRecipients]
  }
  const assignments = await groups()
  await checkSelectors(site, inside, at, reader)
  expect(await site.evidence(issue)).toEqual(before)
  expect(site.marketing()).toHaveLength(0)

  async function checkIncompleteReports() {
    const importAndRead = async (rows?: string[][]) => (await importEvidence(rows)).read()
    expect(await importAndRead()).toEqual(unavailable)
    expect(await importAndRead([clicked])).toMatchObject({ status: 'unknown', coverage: 'partial' })
    const second = (time: string, state: string) => ['copy-2', 'email', reader, time, state]
    expect(await importAndRead([clicked, second(at.slice(0, -1), 'accepted')])).toEqual(unavailable)
    expect(await importAndRead([clicked, second(at, 'rejected')])).toMatchObject({
      status: 'unknown', acceptedCopies: 1, matchedRecipients: 0 })
    expect(await importAndRead([clicked, second(at, 'unknown')])).toMatchObject({
      status: 'unknown', coverage: 'partial', period: { unresolvedCopies: 1 } })
    expect(await importAndRead([clicked, silent, outside])).toMatchObject({
      status: 'unknown', coverage: 'partial', period: { unresolvedCopies: 1 } })
    const partial = await importEvidence([clicked, silent, silent], ago(7))
    expect(await partial.read()).toMatchObject({ status: 'observed', coverage: 'partial', matchedCopies: 1 })
    return partial
  }

  async function withdrawAndReplace() {
    const older = await recoverComparison(site, positive)
    expect(await inside.read()).toMatchObject({ matchedRecipients: 1 })
    await withdrawArchive(site, inside)
    const partial = await checkIncompleteReports()

    const swapped = await importEvidence([clicked, outside])
    const negative = await swapped.read()
    expect(negative).toMatchObject({ status: 'unknown', frozen: 4, acceptedCopies: 2, matchedRecipients: 0, unresolvedRecipients: 4 })
    expect(positive.entrySha256).not.toBe(negative.entrySha256)
    console.log('Synthetic UTC window', from, to, 'outside copies', at, 'observed', positive.observedAt, negative.observedAt)
    expect(await site.evidence(issue)).toEqual(before)

    await eraseClicker(api, clicker, swapped, partial)
    const erased = await (await site.read(swapped.root + '/report')).text()
    expect(erased).toContain(negative.archiveId)
    expect(erased).not.toContain(negative.entrySha256)
    expect((await api(older)).archives).toEqual([])
    const other = 'later@example.test'
    const fresh = await importEvidence([['copy-1', 'email', other, at, 'accepted'], silent], from, other)
    expect(await fresh.read()).toMatchObject({ matchedRecipients: 1 })
    return { fresh, withdrawn: inside }
  }

  return {
    async checkAssignments() { expect(await groups()).toEqual(assignments) },
    withdrawAndReplace,
  }
}

export async function checkOutsideStop(site, { fresh, withdrawn }) {
  expect(await fresh.read()).toMatchObject({ matchedRecipients: 1 })
  await site.stop()
  expect(await fresh.read()).toEqual(unavailable)
  expect((await site.ownerForm('/api/auth/signout', '{}')).status).toBe(204)
  for (const report of [fresh, withdrawn]) {
    expect((await site.ownerForm(report.path, JSON.stringify(report.body))).status).toBe(401)
  }
}
