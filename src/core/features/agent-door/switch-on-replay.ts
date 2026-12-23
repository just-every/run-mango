import type { ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { campaignApprovalPolicy } from '../auth/campaign-approval-policy'
import { besideDay, customers, type SwitchOnReport } from '../switch-on/report'
import { periods } from '../switch-on/routes'
import type { NewsletterDesk } from './newsletter-desk.ts'

const day = 86_400_000
/** The owner's page goes back this far, so an answer never covers a day the owner cannot check. */
export const oldestDays = periods.at(-1)!
const maxExamples = 12
const iso = (at: number) => new Date(at).toISOString()
const number = (n: number) => n.toLocaleString('en-AU')
const count = (n: number, one: string, many = one + 's') => `${number(n)} ${n === 1 ? one : many}`
const sum = <T>(rows: T[], pick: (row: T) => number) => rows.reduce((n, row) => n + pick(row), 0)

type Better = 'old' | 'new' | 'same' | null
type Measure = { label: string; old: string | null; new: string | null; better: Better }
type Example = { at: string; title: string; old: string; new: string; better: Better; note?: string; url?: string }
type Proposal = SwitchOnReport['proposals'][number]
type Sent = SwitchOnReport['outside'][number]

/** People with an address whom Mango holds but does not count as newsletter subscribers. The status the list itself is chosen by. */
async function leftOut(db: D1Database, sender: string) {
  return (await db.prepare(`SELECT count(*) FILTER(WHERE opted_out) optedOut,count(*) FILTER(WHERE NOT opted_out AND email_status IN ('pending','non-subscribed')) neverAgreed
    FROM (SELECT c.email_status,c.email_status='unsubscribed' OR EXISTS(SELECT 1 FROM subscriber_topic_opt_outs t
      WHERE t.contact_id=c.id AND t.topic='newsletter' AND t.sender=?) opted_out FROM contacts c WHERE c.email IS NOT NULL)`)
    .bind(sender).first<{ optedOut: number; neverAgreed: number }>())!
}

/** What today's rules would have done with each issue: the same decision a schedule request gets. */
async function approvals(work: NewsletterDesk, ctx: ToolContext, mine: Proposal[]) {
  const issues = mine.filter(row => row.kind === 'issue'), sizes = [...new Set(issues.filter(row => row.counted).map(row => row.people!))]
  if (!issues.length) return '0'
  const [{ enabled: secondPerson }, decisions] = await Promise.all([campaignApprovalPolicy(ctx.db),
    Promise.all(sizes.map(async size => [size, (await work.issueDecision(ctx, size)).disposition] as const))])
  const bySize = new Map(decisions), found = issues.map(row => !row.counted ? 'unknown' : secondPerson ? 'approval' : bySize.get(row.people!)!)
  const waited = found.filter(item => item === 'approval' || item === 'review').length, unknown = found.filter(item => item === 'unknown').length
  const refused = found.length - waited - unknown - found.filter(item => item === 'autonomous').length
  return `${number(waited)} of ${number(issues.length)}${refused ? `, ${number(refused)} not allowed by today’s policy` : ''}${unknown ? `, ${number(unknown)} unknown` : ''}`
}

function plannedExample(row: Proposal, loaded: boolean, url: (campaignId: string) => string): Example & { rank: number } {
  const { state, atMost, near, plan, reasons } = row.forAgent!, sent = sum(near, item => item.sent), unclear = sum(near, item => item.unknown)
  const missed = row.counted && !row.people && near.some(item => item.origin === 'outside' && item.sent)
  const twice = !row.people && row.counted ? '' : state === 'overlap' ? `, ${plan.length > 1 ? 'at least ' : ''}${number(Math.max(...plan.map(hit => hit.people)))} of them written to twice by Mango’s own messages`
    : state === 'possible' ? `, at most ${number(atMost!)} of them written to twice if both had gone out` : state === 'unknown' ? ', who was already written to is unknown' : ', nobody written to twice'
  const notes = [row.kind === 'welcome' ? `Welcome mail to each new signup, until ${iso(row.to)}.` : '',
    missed ? 'Mango would have written to nobody here, and your scripts did write.' : '', ...reasons].filter(Boolean)
  return { at: iso(row.from), title: row.subject,
    old: near.length ? `${count(sent, 'email')} went out that could reach the same people${unclear ? `, ${number(unclear)} more unclear` : ''}` : loaded ? 'nothing in the loaded log near it' : 'unknown',
    new: (row.people ? count(row.people, 'person', 'people') : 'nobody') + (row.counted ? '' : ' by your manager’s own count') + twice,
    better: missed ? 'old' : null, ...(notes.length ? { note: notes.join(' ') } : {}), ...(row.campaignId ? { url: url(row.campaignId) } : {}),
    rank: state === 'overlap' ? 0 : missed ? 1 : state === 'possible' ? 2 : state === 'unknown' ? 3 : 4 }
}

/** A subject line in a script's log can hold a person's name, so a case goes by its campaign or its script. */
const sentExample = (row: Sent, compared: boolean): Example => ({
  at: iso(row.first), title: row.campaign ? `${row.campaign} (${row.source})` : row.source,
  old: `${count(row.sent, 'email')} sent${row.refused ? `, ${number(row.refused)} not accepted` : ''}${row.unknown ? `, ${number(row.unknown)} unclear` : ''}`,
  new: 'nothing recorded', better: compared && row.sent ? 'old' : null,
  ...(compared ? { note: 'Nothing recorded for Mango would have gone out within a day of this.' } : {}),
})

/** The owner's comparison in the form every tool gives a company's agent. It only reads. */
export async function replay(work: NewsletterDesk, ctx: ToolContext, report: SwitchOnReport, proposals: Proposal[], to: number) {
  // A message planned for later has not had its chance yet.
  const mine = proposals.filter(row => row.from <= to), { outside, mango } = report.totals, own = report.own!
  const [{ optedOut, neverAgreed }, waited] = await Promise.all([
    work.loadSender().then(sender => leftOut(ctx.db, sender.displayName)), approvals(work, ctx, mine)])
  const compared = mine.length > 0, uncounted = mine.filter(row => !row.counted), someCounted = uncounted.length < mine.length
  const apart = report.outside.filter(sent => !mine.some(row => besideDay(sent, row))), missing = apart.filter(row => row.sent).length
  const emails = sum(mine, row => row.people ?? 0), most = Math.min(own.people, sum(mine, row => row.forAgent!.atMost ?? 0))
  const unsure = mine.some(row => row.forAgent!.reasons.length)
  // Mango's own messages alone set the least it can be, whatever is missing from the log.
  const least = own.twice ? `at least ${number(own.twice)}` : 'unknown'
  const twice = mine.every(row => row.forAgent!.state === 'clear') || !uncounted.length && !most ? '0'
    : uncounted.length ? least : own.twice === most ? number(most) : unsure ? `${least}, at most ${number(most)}` : `at most ${number(most)}`
  const counted = (n: number) => someCounted ? `${uncounted.length ? 'at least ' : ''}${number(n)}` : 'unknown'
  const planned = (value: string) => compared ? value : null
  const measures: Measure[] = [
    { label: 'Emails that would have gone out', better: null,
      old: (outside.loaded ? `${number(outside.sent)} in the loaded log${outside.unknown ? `, ${number(outside.unknown)} unclear` : ''}` : 'unknown')
        + (mango.sent ? `, and ${number(mango.sent)} from Mango itself` : ''),
      new: planned(number(emails) + (uncounted.length ? `, ${number(sum(uncounted, row => row.people ?? 0))} of them by your manager’s own count` : '')) },
    { label: 'Different people reached', old: 'unknown', new: planned(counted(own.people)), better: null },
    { label: 'People written to twice by Mango’s messages alone', old: null, new: planned(counted(own.twice)), better: null },
    { label: 'People written to twice in all, if your scripts had kept going too', old: null, new: planned(twice), better: null },
    { label: 'People left out because they opted out or never agreed, as of now', old: 'unknown',
      new: `${number(optedOut + neverAgreed)} (${number(optedOut)} opted out, ${number(neverAgreed)} never agreed)`, better: null },
    { label: 'Issues that would have waited for your yes', old: null, new: planned(waited), better: null },
    { label: 'Script sends with nothing recorded for Mango within a day', old: outside.loaded ? number(missing) : 'unknown', new: outside.loaded ? planned('0') : null, better: compared && missing ? 'old' : null },
  ]
  const headline = !compared
    ? `Nothing is recorded that Mango would have sent in this period${outside.loaded ? `, and the loaded log shows ${count(outside.sent, 'email')} from your scripts` : ' and no log of what your scripts sent is loaded'}, so there is nothing to compare yet.`
    : `Mango would have sent ${count(emails, 'email')} in ${count(mine.length, 'message')}${someCounted ? ` to ${counted(own.people)} ${own.people === 1 && !uncounted.length ? 'person' : 'people'}` : ''}${own.twice ? `, ${counted(own.twice)} of them written to twice by its own messages` : ''}; `
      + (outside.loaded ? `the loaded log shows ${number(outside.sent)} from your scripts. ${twice === '0' ? 'Nobody would have been written to twice, even if both had gone out'
        : unsure ? 'If both had gone out, how many people would have got mail from both is unknown' : `If both had gone out, ${twice} ${most === 1 ? 'person' : 'people'} would have been written to twice`}.`
        : 'what your scripts sent is not loaded, so who was already written to is unknown.')
  // The largest script sends keep a place, so what Mango would have missed is never crowded out.
  const cases = mine.map(row => plannedExample(row, outside.loaded, work.issueUrl)).sort((a, b) => a.rank - b.rank)
  const missed = [...apart].sort((a, b) => b.sent - a.sent).slice(0, Math.max(4, maxExamples - cases.length))
  const crossing = mine.some(row => row.from < report.from || row.to > to)
  const span = periods.find(days => report.asOf - report.from <= days * day)!
  return {
    basis: 'replay' as const, period: { from: iso(report.from), to: iso(to) }, ran_at: iso(report.asOf),
    cases: mine.length + apart.length, headline, measures,
    examples: [...cases.slice(0, maxExamples - missed.length).map(({ rank: _rank, ...item }) => item), ...missed.map(row => sentExample(row, compared))],
    not_compared: [
      ...(!outside.loaded ? ['No log of what your scripts sent is loaded for this period, so who was already written to is unknown.']
        : !outside.complete ? ['The loaded log is not marked complete for this whole period, or some of its rows could not be read, so more may have gone out than is shown.'] : []),
      `Only what your manager recorded as mail it would have sent is here, often recorded afterwards. Mango did not choose it on the day.${crossing ? ' Welcome mail that runs past either end of the period is counted whole.' : ''}`,
      'People are those Mango would allow when each message was recorded, and approvals follow today’s policy. Someone who opted out before then is not counted, even if they had not yet done so on the day.',
      'Whether a mail that was never sent would have brought a reply, a sale or an opt-out is not known.',
      'How many different people your scripts reached, and whether they wrote to anyone twice themselves, is not counted. How many people would have got both messages, and how many script emails went to addresses Mango does not hold, is shown only on the page.',
      ...(report.customerFlows ? [customers] : []),
    ],
    url: `${ctx.origin}/app/switch-on?days=${span}`,
  }
}
