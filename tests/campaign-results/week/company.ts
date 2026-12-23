import { expect } from '@playwright/test'
import { openSync, writeSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { event, eventSigner } from '../../go-live/sendgrid-events'
import { providerEdge } from '../../go-live/edge'
import { agentInstallation } from '../agent-installation.mjs'

// Tidewater Tea is invented. Every address is under the reserved .test domain.
export const sender = { displayName: 'Tidewater Tea', fromEmail: 'news@example.test', replyToEmail: 'hello@example.test',
  physicalAddress: '8 Jetty Road, Brisbane QLD 4000, Australia' }
export const metric = 'tea_order'
const brisbane = 10 * 3600000

export function weekClock() {
  const file = openSync(process.env.WEEK_CLOCK!, 'r+'), started = Date.now(), ran = performance.now()
  const local = (at = Date.now()) => new Date(at + brisbane).toISOString().slice(0, 16)
  return {
    local,
    /** Move the shared wall clock forward to a Brisbane minute. The shift is in whole seconds, so round up: just before the minute, a report up to now is still open. */
    to(time: string) {
      const target = Date.parse(time + ':00Z') - brisbane
      expect(target, 'The clock only moves forward: ' + time).toBeGreaterThan(Date.now() - 1000)
      const shift = Buffer.alloc(8)
      shift.writeBigInt64LE(BigInt(Math.ceil((target - started - (performance.now() - ran)) / 1000)))
      writeSync(file, shift, 0, 8, 0)
    },
  }
}

/** The people around the agent: owner, visitors, subscribers, the shop and the mail provider's edge. */
export async function company() {
  const edge = await providerEdge(), signer = eventSigner()
  const site = await agentInstallation(edge, signer, { challenge: true, handoffsPerMinute: 3000 })
  const { api, request, origin } = site
  let visitor = 0
  const plain = send => send.body.content.find(part => part.type === 'text/plain').value
  const html = send => send.body.content.find(part => part.type === 'text/html').value
  const press = async (link: string) => {
    const response = await request(link, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'confirm=true' })
    await response.body?.cancel()
    return response.status
  }
  const headers = () => ({ Origin: origin, 'CF-Connecting-IP': `198.51.${100 + (visitor >> 8)}.${++visitor % 250 + 1}`, 'Content-Type': 'application/json' })
  const contact = async (email: string) =>
    (await api('/api/contacts/search?address=' + encodeURIComponent(email))).contacts[0]?.id

  return {
    ...site, edge, contact, plain, html,
    marketing: () => edge.sends.filter(send => send.body.headers?.['List-Unsubscribe']),
    async owner() {
      await api('/api/settings/sender', 'PUT', sender)
      await api('/api/settings/sender/confirmation', 'POST', {})
      expect(await press(plain(edge.sends.at(-1)).match(/https:\/\/\S+\/sender-check\/\S+/)[0])).toBe(200)
    },
    async importList(files) {
      const consent = { brandOrLegalSender: sender.displayName, messageCategory: 'newsletter', frequencyDisclosure: 'Weekly',
        destinationJurisdiction: 'AU', consentVersion: 'shop-2024', consentText: 'I agree to receive the Tidewater Tea newsletter.' }
      const preview = await api('/api/audience/import-preview', 'POST', { files, consent })
      let { job } = await api('/api/audience/imports', 'POST', { fingerprint: preview.fingerprint })
      let resumes = 0
      while (['queued', 'applying'].includes(job.state)) resumes++, job = (await api(`/api/audience/imports/${job.id}/resume`, 'POST')).job
      return { preview, job: { ...job, resumes } }
    },
    /** A visitor reads the page, ticks consent, passes the check and maybe presses Confirm. */
    async signup(email: string, { page = '/subscribe', confirm = true } = {}) {
      await new Promise(resolve => setTimeout(resolve, 25))
      const from = headers(), before = edge.sends.length
      const read = async (path: string, init = {}) => {
        const response = await request(origin + path, { headers: from, ...init })
        const body = await response.json()
        expect(response.ok, path + ' ' + JSON.stringify(body)).toBe(true)
        return body
      }
      const info = await read(page + '/info')
      const formReceipt = page === '/subscribe'
        ? (await read(page + '/info', { method: 'POST', body: JSON.stringify({ embedded: false, medium: 'social' }) })).receipt : undefined
      await read(page, { method: 'POST', body: JSON.stringify({ email, consent: true, disclosure: info.disclosure ?? info.info.disclosure,
        'cf-turnstile-response': crypto.randomUUID(), ...(formReceipt ? { formReceipt } : {}) }) })
      // The visitor has the answer before the confirmation leaves.
      await expect.poll(() => edge.sends.length, { message: 'one confirmation for ' + email, timeout: 10_000, intervals: [20] }).toBe(before + 1)
      if (confirm) expect(await press(plain(edge.sends.at(-1)).match(/https:\/\/\S+\/consent\/confirm\/\S+/)[0])).toBe(200)
    },
    /** Signed provider facts for many messages in one request, as SendGrid batches them. */
    async provider(sends, kinds: [string, Record<string, unknown>?][]) {
      for (let i = 0; i < sends.length; i += 200) {
        const facts = sends.slice(i, i + 200).flatMap(send => kinds.map(([kind, extra]) =>
          event(kind, send.to, Date.now(), send.messageId, send.body.custom_args, extra)))
        const body = Buffer.from(JSON.stringify(facts))
        const response = await request(origin + '/webhooks/mail/sendgrid', { method: 'POST', body, headers: signer.headers(body) })
        expect(response.status).toBe(204)
      }
    },
    async click(send, link: number, agent = 'Mozilla/5.0 (Macintosh) Reader') {
      const links = [...html(send).matchAll(/href="(https:\/\/[^"]+\/l\/[^"]+)"/g)].map(match => match[1])
      const response = await request(links[link], { redirect: 'manual', headers: { 'User-Agent': agent } })
      expect(response.status).toBe(302)
    },
    async optOut(send) {
      const link = send.body.headers['List-Unsubscribe'].match(/<(https:[^>]+)>/)[1]
      const response = await request(link, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' })
      expect(response.status).toBe(200)
    },
    /** The owner fulfils a privacy request in the contact's own page. */
    async erase(email: string) {
      let { receipt } = await api('/api/contacts/' + await contact(email), 'DELETE')
      while (receipt.state === 'pending') receipt = (await api('/api/audience/erasures/' + receipt.reference + '/resume', 'POST')).receipt
      expect(receipt.state).toBe('complete')
    },
    async shop() {
      const { token } = await api('/api/settings/integrations', 'POST', { name: 'Tidewater shop', scopes: ['events:write'] })
      let number = 1000
      const post = async body => {
        const response = await request(origin + '/api/integrations/v1/events', { method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        const answer = await response.json()
        expect(response.status, JSON.stringify(answer)).toBe(200)
        return body.eventId
      }
      const fact = async (email: string, valueMinor: number, extra) => post({ metric, contactId: await contact(email), currency: 'AUD',
        eventId: 'order-' + ++number, occurredAt: new Date().toISOString(), valueMinor, ...extra })
      return {
        order: (email: string, valueMinor: number) => fact(email, valueMinor, { kind: 'conversion' }),
        refund: (email: string, valueMinor: number, conversionId: string) => fact(email, valueMinor, { kind: 'refund', conversionId }),
      }
    },
    tick: () => site.scheduled({ cron: '* * * * *' }),
  }
}
