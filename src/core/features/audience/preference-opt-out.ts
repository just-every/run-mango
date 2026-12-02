import { sha256, ulid } from '@/core/shared/ids';
import { portableHash } from './portable-hashes';

const destinations = (emailOwner: string, phoneOwner = emailOwner) => `
  SELECT 'email' AS channel, email AS address FROM contact_email_addresses WHERE contact_id=${emailOwner}
  UNION ALL SELECT 'sms', phone_e164 FROM contact_phones WHERE contact_id=${phoneOwner}`;

export async function preparePreferenceOptOut(db: D1Database, contactId: string, salt: string, now: number) {
  const { results } = await db.prepare(destinations('?1')).bind(contactId)
    .all<{ channel: 'email' | 'sms'; address: string }>();
  const addresses = JSON.stringify(await Promise.all(results.map(async row => ({
    ...row, id: ulid(now), hash: await sha256(`${salt}:${row.address}`), portable: portableHash(row.address),
  }))));
  const guard = {
    sql: `NOT EXISTS (SELECT channel,address FROM (${destinations('?', '?')})
      EXCEPT SELECT json_extract(value,'$.channel'),json_extract(value,'$.address') FROM json_each(?))
      AND NOT EXISTS (SELECT json_extract(value,'$.channel'),json_extract(value,'$.address') FROM json_each(?)
      EXCEPT SELECT channel,address FROM (${destinations('?', '?')}))`,
    params: [contactId, contactId, addresses, addresses, contactId, contactId],
  };
  function statements(operation: string) {
    const applied = 'EXISTS (SELECT 1 FROM contact_history WHERE id=? AND kind=\'preference-unsubscribe\')';
    return [
      db.prepare(`INSERT INTO surviving_opt_outs (id,destination_hash,channel,reason,occurred_at,created_at,updated_at)
        SELECT json_extract(value,'$.id'),json_extract(value,'$.hash'),json_extract(value,'$.channel'),
          'preference-unsubscribe',?,?,? FROM json_each(?) WHERE ${applied}
        ON CONFLICT(destination_hash,channel,reason) DO UPDATE SET occurred_at=excluded.occurred_at,
          updated_at=excluded.updated_at WHERE surviving_opt_outs.occurred_at<=excluded.occurred_at`)
        .bind(now, now, now, addresses, operation),
      db.prepare(`INSERT INTO audience_portable_hashes(destination_hash,portable_hash)
        SELECT json_extract(value,'$.hash'),json_extract(value,'$.portable') FROM json_each(?)
        WHERE ${applied} ON CONFLICT DO NOTHING`).bind(addresses, operation),
      ...(['email', 'sms'] as const).flatMap(channel => {
        const table = channel === 'email' ? 'contact_email_addresses' : 'contact_phones';
        return [
          db.prepare(`UPDATE ${table} SET channel_status='unsubscribed',channel_status_at=?,updated_at=max(updated_at,?)
            WHERE contact_id=? AND channel_status<>'suppressed' AND COALESCE(channel_status_at,0)<=? AND ${applied}`)
            .bind(now, now, contactId, now, operation),
          db.prepare(`UPDATE contacts SET ${channel}_status='unsubscribed',${channel}_status_at=?,updated_at=max(updated_at,?)
            WHERE id=? AND ${channel}_status<>'suppressed' AND COALESCE(${channel}_status_at,0)<=? AND ${applied}
            AND EXISTS (SELECT 1 FROM ${table} WHERE contact_id=?)`).bind(now, now, contactId, now, operation, contactId),
        ];
      }),
    ];
  }
  return { destinations: results, guard, statements };
}
