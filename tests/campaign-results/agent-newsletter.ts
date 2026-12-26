import { expect, test } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { waitForMailBudget } from './cost-base-mail-proof'
import { providerEdge } from '../go-live/edge'
import type { chosenCatalogEdge } from '../go-live/chosen-catalog-edge'
import { event, eventSigner } from '../go-live/sendgrid-events'
import { sender } from '../go-live/harness'
import { agentInstallation } from './agent-installation.mjs'

export const schedule = 'mango.issues.schedule'
export const sendScope = 'campaigns:send'
export const fresh = () => ({ idempotency_key: crypto.randomUUID() })
export const error = answer => answer.result?._meta?.['com.runeditrun/error']?.code ?? answer.body?.error?.data?.code

// Overlap independent installations in pairs per Playwright worker. Drain
// every pair before reporting failures, including the remaining restart checks.
export async function independentSteps(steps: [string, () => Promise<void>][]) {
  const errors: unknown[] = []
  for (let i = 0; i < steps.length; i += 2) {
    const pair = steps.slice(i, i + 2)
    const results = await Promise.allSettled(pair.map(([title, run]) => test.step(title, run)))
    for (const result of results) if (result.status === 'rejected') errors.push(result.reason)
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length) throw new AggregateError(errors, 'Independent newsletter checks failed')
}

export async function newsletter(readers: string[], journey, { shop, ...installation }: { shop?: ReturnType<typeof chosenCatalogEdge>; [option: string]: unknown } = {}) {
  const edge = await providerEdge(shop && { commerce: async request => { if (shop.delay()) await wait(shop.delay()); return shop.commerce(request) }, links: shop.links })
  let site
  try {
    const signer = eventSigner()
    site = await agentInstallation(edge, signer, { shop: !!shop, ...installation })
    const { api, tool, request } = site
    const confirm = async (pattern: RegExp) => {
      const text = installation.provider === 'resend' ? edge.resend.sends.at(-1)!.body.text
        : edge.sends.at(-1)!.body.content.find(part => part.type === 'text/plain').value
      const response = await request(text.match(pattern)[0], { method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'confirm=true' })
      expect(response.status).toBe(200)
      await response.body.cancel()
    }
    await api('/api/settings/sender', 'PUT', sender)
    const checkSender = async () => {
      await api('/api/settings/sender/confirmation', 'POST', {})
      await confirm(/https:\/\/\S+\/sender-check\/\S+/)
    }
    await checkSender()
    // Confirmation and marketing handoffs share the installation's clock.
    // A deferred public signup still returns success and sends no link.
    const waitForHandoff = async () => waitForMailBudget(await site.database('DB'), site.now)
    const subscribe = async (email: string) => {
      await waitForHandoff()
      const { disclosure } = await api('/subscribe/info')
      const { receipt } = await api('/subscribe/info', 'POST', { embedded: false, medium: 'social' })
      await api('/subscribe', 'POST', { email, consent: true, disclosure, formReceipt: receipt })
    }
    const signup = async (email: string) => {
      await subscribe(email)
      await confirm(/https:\/\/\S+\/consent\/confirm\/\S+/)
    }
    for (const reader of readers) await signup(reader)
    const marketing = () => edge.sends.filter(send => send.body.headers?.['List-Unsubscribe'])
    const notify = async (send, kinds: string[], extra = {}) => {
      // The transport emits correlation on the message, outside personalizations.
      expect(typeof send.body.custom_args.mango_handoff_key).toBe('string')
      const body = Buffer.from(JSON.stringify(kinds.map(kind => event(kind, send.to, send.at,
        send.messageId, send.body.custom_args, extra))))
      const response = await request(site.origin + '/webhooks/mail/sendgrid', { method: 'POST', body, headers: signer.headers(body, String(Math.floor(site.now() / 1000))) })
      expect(response.status).toBe(204)
    }
    const review = campaign_id => tool('mango.issues.review', { campaign_id }, 'campaigns:read')
    const report = async campaign_id => (await tool('mango.newsletter.report', { campaign_id }, 'reports:read')).issues[0]
    const draft = async (extra = {}) => {
      // Wait across the seed's 23:59 cutoff when a due-now test would
      // otherwise miss its window while exercising a decision or restart.
      const untilMidnight = 86400000 - (Date.now() + 10 * 3600000) % 86400000
      if (!('send_at' in extra) && untilMidnight < 90000) await wait(untilMidnight + 100)
      return tool('mango.issues.draft', {
        subject: 'Winter harvest', preheader: 'At the market', body_html: '<p>Blood oranges this week.</p>',
        audience_id: 'newsletter', send_at: sendTime(), ...extra, ...fresh(),
      }, 'campaigns:write')
    }
    const optOut = async email => {
      const { contacts } = await api('/api/contacts/search?address=' + encodeURIComponent(email))
      await api('/api/contacts/' + contacts[0].id + '/opt-out', 'POST', { channel: 'email' })
    }
    const send = args => site.call(schedule, args, sendScope)
    const owner = campaign_id => api('/api/campaigns/' + campaign_id)
    const evidence = ({ campaign_id, revision_id }) =>
      api('/api/campaigns/' + campaign_id + '/results?eligibilityRevisionId=' + revision_id)
    const tick = () => site.scheduled({ cron: '* * * * *' })
    await journey({ ...site, checkSender, subscribe, signup, waitForHandoff, draft, review, report, marketing, notify, edge, optOut, send, owner, evidence, tick })
    expect(edge.unexpected).toHaveLength(0)
  } finally {
    try { await site?.close() } finally { await edge.close() }
  }
}

// The seed takes a whole minute in Australia/Brisbane (UTC+10). 23:59 is its deadline.
export function sendTime(instant = Date.now()) {
  return new Date(instant + 10 * 3600000).toISOString().slice(0, 16)
}
export function commit({ campaign_id, revision_id, saved_at, audience, review_digest }) {
  return { campaign_id, revision_id, saved_at, audience_id: audience.id, review_digest, ...fresh() }
}
