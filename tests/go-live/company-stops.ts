import {createHash} from 'node:crypto';
import {json, type Installation} from './harness';

const day = 86_400_000;
const at = (name: string) => `${name}@example.test`;
/** People who said stop themselves. Only these are for the relay, which ends the mail of every company tool for them. */
export const theyStopped = ['told-owner', 'left-before', 'complained', 'left-then-bounced'];
/** People Mango may not write to for any other reason. Each block holds in Mango and is no opt-out to hand over. */
export const onlyHeld = ['blocked-by-owner', 'door-free-reason', 'door-own-word', 'bounced', 'sample', 'no-reason', 'cleaned', 'never-asked', 'waiting'];

/** One address of each kind, recorded through the installation's own doors. What an earlier installation knew arrives
 * the way a company moves it: as the opt-out lines of a Mango audience export. */
export async function recordStops(site: Installation, cookie: string, now: number,
  carry: (preset: string, names: string[], csv?: string) => Promise<void>) {
  const post = async (path: string, body: object, status = 200) => json(await site.call(path, {method: 'POST', cookie, body}), status);
  const time = now - 10 * day;
  const line = (name: string, table: 'surviving_opt_outs' | 'contact_suppressions', reasons: string[]) => {
    const hash = createHash('sha256').update(`mango-audience-export-v1:${at(name)}`).digest('hex');
    const rows = reasons.map((reason, index) => ({id: `${name}-${index}`, channel: 'email', destination_hash: hash,
      occurred_at: time, created_at: time, updated_at: time, ...(table === 'surviving_opt_outs' ? {reason} : {cause: reason, contact_id: null, provider_event_id: null})}));
    const ledger = JSON.stringify({opt_outs: {hash, surviving_opt_outs: [], contact_suppressions: [], [table]: rows}});
    return `,,,unsubscribed,,,,,,,,"${ledger.replaceAll('"', '""')}"`;
  };
  await carry('mango', [], ['email,phone,display_name,email_status,sms_status,consent_source,consent_timestamp,consent_method,consent_ip,confirmation_timestamp,confirmation_ip,ledger_json',
    line('complained', 'surviving_opt_outs', ['complaint']), line('left-then-bounced', 'surviving_opt_outs', ['recipient-unsubscribe', 'hard-bounce']),
    line('bounced', 'surviving_opt_outs', ['hard-bounce']), line('sample', 'surviving_opt_outs', ['sample-import']),
    line('no-reason', 'surviving_opt_outs', ['unsubscribed'])].join('\n'));
  await carry('csv-subscribed', ['told-owner', 'blocked-by-owner', 'door-free-reason', 'door-own-word', 'complained', 'left-then-bounced', 'bounced', 'sample', 'no-reason']);
  await carry('csv-unsubscribed', ['left-before']);
  await carry('csv-cleaned', ['cleaned']);
  await carry('csv-non-subscribed', ['never-asked']);
  const contact = async (name: string) => (await site.rows(`SELECT id FROM contacts WHERE email='${at(name)}'`))[0].id as string;
  await post(`/api/contacts/${await contact('told-owner')}/opt-out`, {channel: 'email'});
  let {job} = await post('/api/audience/bulk', {contactIds: [await contact('blocked-by-owner')], action: 'suppress', channel: 'email'}, 202);
  while (job.state !== 'complete') ({job} = await post(`/api/audience/bulk/${job.id}/resume`, {}));
  const {token} = await post('/api/settings/integrations', {name: 'Shop records', scopes: ['contacts:write']}, 201);
  for (const [name, reason] of [['door-free-reason', 'Bought list'], ['door-own-word', 'unsubscribe']])
    await json(await site.call('/api/integrations/v1/suppressions', {method: 'POST', headers: {Authorization: `Bearer ${token}`},
      body: {email: at(name), reason, idempotencyKey: `stop-${name}`}}), 200);
  const {disclosure} = await json(await site.call('/subscribe/info'), 200);
  await json(await site.call('/subscribe', {method: 'POST', headers: {'CF-Connecting-IP': '198.51.100.60'},
    body: {email: at('waiting'), consent: true, disclosure, 'cf-turnstile-response': 'waiting-once'}}), 202);
}
