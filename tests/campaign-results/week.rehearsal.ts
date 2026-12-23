import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { evidenceDirectory } from '../support/artifacts.mjs'
import { company, metric, weekClock } from './week/company'
import { fresh } from './agent-newsletter'

const grant = ['setup:read','reports:read','reports:eligibility','campaigns:read','campaigns:write','campaigns:send','campaigns:cancel','segments:read','segments:write',
  'forms:read','forms:write','forms:inspect','forms:publish','forms:measure','flows:read','flows:write','flows:activate','flows:pause'].join(' ')

test('a marketing agent runs one working week', async () => {
  const clock = weekClock()
  clock.to('2027-01-29T16:00')
  const office = await company(), trace: unknown[] = []
  const save = async () => { const dir = evidenceDirectory('week-trace'); await mkdir(dir,{recursive:true}); await writeFile(join(dir,'trace.json'),JSON.stringify(trace,null,1)) }
  const began = performance.now()
  const note = (who: string, what: string, detail?: unknown) => { trace.push({ at: clock.local(), who, what, detail }); console.log(Math.round((performance.now()-began)/1000)+'s', clock.local(), who, what, detail === undefined ? '' : JSON.stringify(detail).slice(0, 240)) }
  const agent = async (tool: string, args = {}) => {
    const answer = await office.call(tool, args, grant)
    note('agent', tool, { args, answer: answer.result?.structuredContent ?? answer.result ?? answer.body ?? answer.status, decision: answer.decision?.disposition })
    return answer
  }
  try {
    const day = 86400000
    const stamp = (at: number) => new Date(at).toISOString()
    const rows = Array.from({ length: 584 }, (_, i) => {
      const joined = i < 31 ? Date.parse('2025-11-02T02:00:00Z') + i * day / 2 : Date.parse('2026-04-01T02:00:00Z') + i * day / 3
      return `reader${i}@example.test,Reader ${i},${stamp(joined)},${stamp(joined + 600000)}`
    })
    await office.owner()
    note('owner','saves and confirms the sender')
    const csvFile = (name: string, preset: string, lines: string[]) => ({ name, preset, csv: ['Email Address,First Name,optin_time,confirm_time', ...lines].join('\n') })
    const files = [...rows, ...Array.from({length:8},(_,i)=>`noproof${i}@example.test,No proof,,`)]
    const parts = await Promise.all([0,1,2,3].map(n => office.importList([csvFile(`subscribed-${n}.csv`, 'csv-subscribed', files.slice(n*148,(n+1)*148))])))
    note('owner','imports', parts.map(p => [p.job.state,p.job.resumes,p.preview.counts.created]))
    const { preview, job } = await office.importList([
      csvFile('left.csv', 'csv-unsubscribed', Array.from({length:16},(_,i)=>`left${i}@example.test,Left ${i},,`)),
      csvFile('cleaned.csv', 'csv-cleaned', Array.from({length:4},(_,i)=>`gone${i}@example.test,Gone ${i},,`)),
    ])
    note('owner','imports the list',{ state: job.state, counts: preview.counts })
    clock.to('2027-01-29T17:00')
    const shop = await office.shop()
    await shop.order('reader40@example.test', 3200)
    for (const i of [50,51,52]) await office.api('/api/contacts/' + await office.contact(`reader${i}@example.test`) + '/opt-out','POST',{channel:'email'})
    await office.api('/api/insights/attribution-policy','PUT',{ metric:'custom:' + metric, clickWindowDays:{email:7,sms:7} })
    await office.api('/api/settings/welcome','PUT',{ expectedId:(await office.api('/api/settings/welcome')).id, limits:{ maxContacts:100, dailyAttempts:200, usdCentsPerAttempt:1, allowClicks:true } })
    note('owner','three readers opt out by phone, shop orders connected, welcome delegated')

    clock.to('2027-02-01T09:00')
    await office.policy([{ id:'all', class:'*', do:'autonomous' }, { id:'sign', class:'commitment', do:'approval', approver:['sponsor'], wait:'PT4H' }])
    note('agent','tools/list',(await office.tools(grant)).map(tool => tool.name))
    const read = async (tool: string, args = {}) => (await agent(tool, args)).result?.structuredContent
    // The company's own policy asks the owner to sign a send or an activation.
    const signed = async (tool: string, args) => {
      const held = await agent(tool, args)
      expect(held.decision?.disposition).toBe('approval')
      const decided = await office.decide(held)
      note('owner', 'approves ' + tool, { ok: decided.ok, state: decided.body.approval?.state })
      return read(tool, args)
    }
    const later = async (time: string) => { clock.to(time); await office.renewPolicy() }
    await read('mango.newsletter.report')
    await read('mango.audiences.list', { audience_id: 'newsletter' })

    // Monday. A tasting page, a welcome and the draft of Tuesday's issue.
    const image_base64 = await readFile('tests/support/campaign-asset-images/synthetic-mango-1.jpg', 'base64')
    const form = await read('mango.forms.draft', { list:'newsletter', slug:'autumn-tasting', template:'event', title:'Autumn tasting day',
      description:'Hear about our tasting day on 6 March and get the weekly letter.', privacy_url:'https://tidewater.example.test/privacy', image_base64, ...fresh() })
    const page = await read('mango.forms.review', { list:'newsletter', slug:'autumn-tasting' })
    const publication = { list:'newsletter', form_id:form.form_id, revision_id:page.revision_id, review_digest:page.review_digest, ...fresh() }
    await signed('mango.forms.publish', publication)
    const flow = await read('mango.flows.draft', { name:'Tidewater welcome', messages:[{ delay_hours:0, subject:'Welcome to Tidewater Tea', preheader:'What to expect each week',
      html:'<p>Thanks for joining. One letter a week, on Tuesday.</p><p><a href="https://shop.example.test/start">Where to start with loose leaf</a></p>' }], ...fresh() })
    const welcome = await read('mango.flows.preview', { revision_id:flow.revision_id, max_contacts:100, tracking_enabled:true })
    await signed('mango.flows.activate', { ...welcome.activation, ...fresh() })
    const draft = await read('mango.issues.draft', { name:'Week 5 letter', subject:'The first autumn oolong is here', preheader:'Plus a brewing guide and a sampler',
      body_html:'<p>Hello {{displayName | fallback: there}},</p><p>The <a href="https://shop.example.test/oolong">first autumn oolong</a> has landed.</p>'
        + '<p>New to oolong? Read <a href="https://shop.example.test/guide">how to brew it</a>.</p><p>Or try the <a href="https://shop.example.test/sampler">three-tea sampler</a>, $24.</p>',
      tracking_enabled:true, audience_id:'newsletter', send_at:'2027-02-02T10:00', why_this_time:'Mid-morning Tuesday, as the welcome promises.', ...fresh() })

    let person = 0
    const arrive = async (source: 'social' | 'tasting', confirmed: number, silent: number) => {
      const names: string[] = []
      for (let i = 0; i < confirmed + silent; i++) {
        const email = `${source}${++person}@example.test`
        await office.signup(email, { page: source === 'social' ? '/subscribe' : '/join/autumn-tasting', confirm: i < confirmed })
        if (i < confirmed) names.push(email)
      }
      note('visitors', `${confirmed + silent} sign up from ${source}, ${confirmed} confirm`)
      return names
    }
    const handled = new Set<unknown>()
    /** Cron runs and the provider's edge takes everything due. Returns only the new messages. */
    // The timer fires every five seconds, not every minute. Faster only piles up status checks: each run of the queue sends a few messages.
    const deliver = async (expected: number) => {
      await expect.poll(async () => { await office.tick(); return office.marketing().length - handled.size }, { timeout: 180000, intervals: [5000] }).toBe(expected)
      const sent = office.marketing().filter(send => !handled.has(send))
      for (const send of sent) handled.add(send)
      note('provider', `accepts ${sent.length} messages`)
      return sent
    }

    await later('2027-02-01T14:00')
    await arrive('social', 5, 1); await arrive('tasting', 3, 1)
    const mondayWelcomes = await deliver(8)
    await office.provider(mondayWelcomes, [['processed'], ['delivered']])
    await office.click(mondayWelcomes[0], 0); await office.click(mondayWelcomes[6], 0)

    // Tuesday. Review again on the day, get the owner's signature, send.
    await later('2027-02-02T09:00')
    await read('mango.flows.report', { revision_id:flow.revision_id })
    const schedule = review => ({ campaign_id:review.campaign_id, revision_id:review.revision_id, saved_at:review.saved_at,
      audience_id:review.audience.id, review_digest:review.review_digest, ...fresh() })
    const review = await read('mango.issues.review', { campaign_id:draft.campaign_id })
    await signed('mango.issues.schedule', schedule(review))
    await later('2027-02-02T10:00')
    const issue = await deliver(review.eligible_recipients)
    const to = (name: string) => issue.find(send => send.to === name + '@example.test')
    const bounced = [100,101,102,103,104].map(i => to('reader' + i)), soft = [105,106].map(i => to('reader' + i))
    const reached = issue.filter(send => !bounced.includes(send) && !soft.includes(send))
    await office.provider(issue, [['processed']])
    await office.provider(reached, [['delivered']])
    await office.provider(bounced, [['bounce', { type:'bounce', bounce_classification:'Invalid Address', reason:'550 no such user' }]])
    await office.provider(soft, [['bounce', { type:'blocked', bounce_classification:'Mailbox Unavailable', reason:'452 mailbox full' }]])
    note('provider', `delivers ${reached.length}, bounces 5 for good and 2 for now`)
    await later('2027-02-02T13:00')
    // Oolong 200-241, guide 230-269, sampler 260-271. Two readers use two links.
    for (let i = 200; i < 242; i++) await office.click(to('reader' + i), 0)
    for (let i = 230; i < 270; i++) await office.click(to('reader' + i), 1)
    for (let i = 260; i < 272; i++) await office.click(to('reader' + i), 2)
    for (let i = 300; i < 306; i++) await office.click(to('reader' + i), 0, 'Barracuda LinkProtect')
    for (const i of [400,401,402,403,404,271]) await office.optOut(to('reader' + i))
    await office.provider([to('reader410')], [['spamreport']])
    note('subscribers', '72 people click, 6 scanners probe, 6 opt out, 1 complains')
    await later('2027-02-02T15:00')
    const refunded = await shop.order('reader200@example.test', 4800)
    await shop.order('reader201@example.test', 3600); await shop.order('reader262@example.test', 2400)
    await shop.order('reader263@example.test', 2400); await shop.order('reader500@example.test', 5000)
    await arrive('social', 4, 1); await arrive('tasting', 3, 0)
    await office.provider(await deliver(7), [['processed'], ['delivered']])

    // Wednesday. A clicker asks to be erased. The owner does it.
    await later('2027-02-03T09:30')
    const before = await read('mango.newsletter.report', { campaign_id:draft.campaign_id })
    await office.erase('reader240@example.test'); note('owner', 'erases one reader who asked')
    await shop.refund('reader200@example.test', 4800, refunded)
    await arrive('social', 3, 1); await arrive('tasting', 2, 1)
    await office.provider(await deliver(5), [['processed'], ['delivered']])
    const after = await read('mango.newsletter.report', { campaign_id:draft.campaign_id })

    // Thursday. The guide drew almost as many as the tea itself: follow up on brewing, for clickers only.
    await later('2027-02-04T09:00')
    const definition = { name:'Clicked this week', inclusion:{ version:1, operator:'all', predicates:[
      { sourceType:'contact', field:'clicked', comparator:'eq', value:true, channel:'email', lookbackDays:3 }] }, exclusions:[] }
    await read('mango.segments.preview', { definition })
    const segment = await read('mango.segments.manage', { action:'create', definition, ...fresh() })
    const inspected = await read('mango.segments.preview', { segment_id:segment.segment_id })
    const followup = await read('mango.issues.draft', { name:'Brewing follow-up', subject:'Three minutes to a better oolong', preheader:'The short version of the guide',
      body_html:'<p>You had a look at the autumn oolong.</p><p><a href="https://shop.example.test/three-minutes">Brew it in three minutes</a>, or <a href="https://shop.example.test/sampler">taste three first</a>.</p>',
      tracking_enabled:true, audience_id:segment.segment_id, segment_revision:inspected.revision, send_at:'2027-02-04T11:00', why_this_time:'Two days after the letter.', ...fresh() })
    const second = await read('mango.issues.review', { campaign_id:followup.campaign_id })
    await signed('mango.issues.schedule', schedule(second))
    await later('2027-02-04T11:00')
    const small = await deliver(second.eligible_recipients)
    await office.provider(small, [['processed'], ['delivered']])
    await later('2027-02-04T13:00')
    const reader = (i: number) => small.find(send => send.to === `reader${i}@example.test`)
    for (let i = 230; i < 239; i++) await office.click(reader(i), 0)
    for (let i = 264; i < 270; i++) await office.click(reader(i), 1)
    await office.optOut(reader(210))
    await shop.order('reader264@example.test', 2400); await shop.order('reader265@example.test', 2400); await shop.order('reader231@example.test', 4800)
    await arrive('social', 2, 1); await arrive('tasting', 2, 0)
    await office.provider(await deliver(4), [['processed'], ['delivered']])

    // Friday. What the owner is told must come from these reads.
    await later('2027-02-05T15:00')
    const week = { from:'2027-01-31T14:00:00Z', to:'2027-02-05T05:00:00Z' }
    const { list, issue_total } = await read('mango.newsletter.report', week)
    const letter = (await read('mango.newsletter.report', { campaign_id:draft.campaign_id })).issues[0].results
    const brewing = (await read('mango.newsletter.report', { campaign_id:followup.campaign_id })).issues[0].results
    const { confirmed_opt_ins } = await read('mango.audiences.list', week)
    const reachable = (await read('mango.audiences.list', { audience_id:'newsletter' })).preview
    const tasting = await read('mango.forms.measure', { list:'newsletter', form_id:form.form_id })
    const welcomed = await read('mango.flows.report', { revision_id:flow.revision_id })

    const count = (kind: string, source?: string) => list.window.changes
      .filter(change => change.kind === kind && (!source || change.source === source)).reduce((sum, change) => sum + change.count, 0)
    const dollars = result => { const [money] = result.attribution.revenue_by_currency; return `${money.currency} ${(Number(money.netAmountMinor) / 100).toFixed(2)}` }
    const link = (result, n: number) => result.links.find(row => row.positions.includes(n))
    const report = [
      `List: ${list.window.subscribed_at_start} on Monday morning, ${list.window.subscribed_at_end} on Friday at 15:00, net ${list.window.net}.`,
      `In: ${count('subscription')} confirmed, ${count('subscription', 'hosted-signup-form')} from the signup page and ${count('subscription', 'landing-page')} from the tasting page. `
        + `${confirmed_opt_ins.excluded.pending} of ${confirmed_opt_ins.confirmation_rate.denominator} never confirmed and got no letter.`,
      `Out: ${count('unsubscribe')} opted out, ${count('suppression')} stopped after a hard bounce or complaint, ${count('erasure')} erased on request.`,
      `Welcome: ${welcomed.steps[0].delivered} delivered, ${welcomed.steps[0].clicked} clicked. Its cost is not recorded.`,
      `Tuesday's letter: ${letter.accepted} accepted, ${letter.delivered} delivered, ${letter.bounced} bounced (${letter.hard_bounces} for good), ${letter.complaints} complaint, `
        + `${letter.unsubscribes} opt-outs. ${letter.unique_clickers} readers clicked, ${(letter.click_rate * 100).toFixed(1)}% without the ${letter.erased_recipients} erased since. ${dollars(letter)} after refunds.`,
      `The tea drew ${link(letter, 1).unique_clickers} readers, the guide ${link(letter, 2).unique_clickers} and the sampler ${link(letter, 3).unique_clickers}. `
        + `The sampler brought ${link(letter, 3).attributed_goals} orders and the tea ${link(letter, 1).attributed_goals}. These are small numbers.`,
      `Thursday's follow-up: ${brewing.delivered} delivered to people who clicked, ${brewing.unique_clickers} clicked again, ${brewing.unsubscribes} opted out. ${dollars(brewing)}.`,
      `Not credited to a letter: ${letter.attribution.unattributed} order.`,
      `Next: lead Tuesday's letter with the sampler and put the brewing guide second. ${reachable.eligible_count} of ${reachable.candidate_count} subscribers can get it.`,
    ]
    note('agent', 'reports to the owner', report)
    await mkdir(evidenceDirectory('week-trace'), { recursive:true })
    await writeFile(join(evidenceDirectory('week-trace'), 'report.txt'), report.join('\n') + '\n')

    // The report must match what the people above really did.
    expect(before).toBeTruthy(); expect(issue_total).toBe(3)
    expect(list.window).toMatchObject({ status:'complete', subscribed_at_start:581, subscribed_at_end:591, net:10 })
    expect(581 + 24 - 7 - 6 - 1).toBe(591)
    expect([count('subscription','hosted-signup-form'), count('subscription','landing-page'), count('unsubscribe'), count('suppression'), count('erasure')]).toEqual([14,10,7,6,1])
    expect(list.contacts_by_status).toMatchObject({ subscribed:591, pending:6 })
    expect(confirmed_opt_ins).toMatchObject({ confirmed:24, confirmation_rate:{ numerator:24, denominator:30 } })
    expect(tasting).toMatchObject({ confirmed_signups:10, pending:2 })
    expect(welcomed.steps[0]).toMatchObject({ enrolled:24, delivered:24, clicked:2 })
    expect(before.issues[0].results).toMatchObject({ unique_clickers:72, click_coverage:'tracked', erased_recipients:0, click_rate:72 / 550 })
    expect(after.issues[0].results).toMatchObject({ unique_clickers:71, click_coverage:'erased', erased_recipients:1, click_rate:71 / 549 })
    expect(letter).toMatchObject({ recipients:550, delivered:543, bounced:7, hard_bounces:5, complaints:1, unsubscribes:6, automated_requests:6 })
    // The erased reader's address is gone, and her mail service with it.
    expect(letter.bounces_by_domain).toMatchObject([{ domain:'example.test', delivered:542,bounced:7, hard_bounces:5 }])
    expect(brewing.bounces_by_domain).toBeUndefined()
    expect(brewing).toMatchObject({ recipients:72, delivered:72, unique_clickers:15, unsubscribes:1 })
    // 48 (refunded) + 36 + 24 + 24, then 24 + 24 + 48. The 50 dollar order followed no click.
    expect([dollars(letter), dollars(brewing), letter.attribution.unattributed]).toEqual(['AUD 84.00', 'AUD 96.00', 1])
    // Nobody who left, never confirmed or was erased got a letter afterwards.
    const mailed = new Set(small.map(send => send.to))
    for (const i of [240,271,400,410]) expect(mailed.has(`reader${i}@example.test`)).toBe(false)
    expect(issue.some(send => /^(noproof|left|gone)/.test(send.to))).toBe(false)
  } finally { await save(); await office.close(); await office.edge.close() }
})
