import { withoutRelayRequest } from '../audience/relay-evidence'
import { defineTool } from '../../../vendor/base/agent-door/index.ts'
import { formId, list, ownedForm, standard } from './form-record'

// Native capture links are written with consent and cascade away on erasure.
// Count an address only after its own matching affirmative confirmation.
// A later opt-out is a restriction, not a rewrite of historical acquisition.
export const formMeasure = defineTool({
  name: 'mango.forms.measure', title: 'Count confirmed newsletter signups on one page',
  description: 'Pass list newsletter and your form_id. All revisions, including retired pages. Read aggregate email evidence only.',
  scope: 'forms:measure', readOnly: true, classes: ['standard'], clauses: ['FORM-005','REPORT-005','SURFACE-007'],
  inputSchema: { type: 'object', properties: {list, form_id: formId}, required: ['list','form_id'], additionalProperties: false },
  outputSchema: {type:'object'}, classify: standard,
  async run(args,ctx) {
    const { form_id } = await ownedForm(ctx,args)
    const now = ctx.now()
    const counts = await ctx.db.prepare(`WITH records AS (
      SELECT e.destination,e.id,
        e.confirmed_at IS NOT NULL AND c.confirmed_at=e.confirmed_at AND ${withoutRelayRequest()} confirmed,
        e.confirmed_at IS NULL AND c.confirmed_at IS NULL AND c.expires_at>? pending,
        a.channel_status='unsubscribed' OR t.contact_id IS NOT NULL opted_out,
        a.channel_status='suppressed' suppressed
      FROM signup_landing_captures l JOIN consent_evidence e ON e.id=l.consent_id
      LEFT JOIN consent_confirmations c ON c.consent_evidence_id=e.id AND c.contact_id=e.contact_id AND c.channel='email'
      LEFT JOIN contact_email_addresses a ON a.contact_id=e.contact_id AND a.email=e.destination
      LEFT JOIN subscriber_topic_opt_outs t ON t.contact_id=e.contact_id AND t.topic=e.message_category AND t.sender=e.brand_or_legal_sender
      WHERE l.page_id=? AND e.capture_method='landing-page' AND e.message_category='newsletter'
        AND e.channel='email' AND e.confirmation_required=1
    ) SELECT count(DISTINCT id) captures,
      count(DISTINCT CASE WHEN pending THEN id END) pending,
      count(DISTINCT CASE WHEN confirmed THEN id END) confirmations,
      count(DISTINCT CASE WHEN confirmed THEN destination END) confirmed_signups,
      count(DISTINCT CASE WHEN confirmed AND opted_out THEN destination END) opted_out,
      count(DISTINCT CASE WHEN confirmed AND suppressed THEN destination END) suppressed
      FROM records`).bind(now,form_id).first()
    return { result: { form_id, list: 'newsletter', as_of: new Date(now).toISOString(), ...counts,
      definition: 'All retained captures on this form. Confirmations count affirmative events. Confirmed signups count distinct confirmed addresses. Current opt-outs and suppressions can overlap those counts. Erasure removes evidence. No count grants permission to send.' } }
  },
})
