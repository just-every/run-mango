import { domainSpellings } from './import-address';
import { portableHash } from './portable-hashes';
import { ownStopSql } from './public-resubscribe-policy';

/** Reasons that say mail could not arrive, never that the person objected. */
const deliveryReasons = ['hard', 'hard-bounce', 'three-consecutive-soft-bounces', 'import-cleaned-or-bounced'];
const quoted = (values: string[]) => values.map(value => `'${value}'`).join(',');

/** Everything this address can be held or stopped under: both spellings of an accented domain, and each in the brackets
 * a mail program writes, which an earlier import or an agent's stop kept before Mango read them off. */
export const stopSpellings = (email: string) => domainSpellings(email).flatMap(value => [value, `<${value}>`, `<mailto:${value}>`]);

/** The person confirmed again in Mango after the restriction. An imported time never counts. */
export const rejoinedSql = (destination: string, since: string) => `EXISTS(SELECT 1 FROM consent_evidence e
  JOIN consent_confirmations p ON p.consent_evidence_id=e.id AND p.confirmed_at IS NOT NULL
  WHERE e.channel='email' AND e.destination=${destination} AND e.confirmed_at IS NOT NULL AND e.occurred_at>${since})`;

export type Restriction = { kind: 'stop' | 'delivery' | 'block'; at: number; reason: string };

/** What stands against mail to one address, kept apart: the person's own stop, mail that failed,
 * and a block by the company or for a reason Mango cannot read. Missing permission is none of these. */
export async function emailRestrictions(db: D1Database, hash: (email: string) => Promise<string>, email: string): Promise<Restriction[]> {
  const emails = stopSpellings(email);
  // An opt-out restored from another installation is named by its portable identity until it is claimed.
  const hashes = (await Promise.all(emails.map(async value => [await hash(value), portableHash(value)]))).flat();
  const { results } = await db.prepare(`SELECT kind,at,reason FROM (
      SELECT CASE WHEN ${ownStopSql('o')} THEN 'stop' WHEN o.reason IN (${quoted(deliveryReasons)}) THEN 'delivery' ELSE 'block' END kind,
        o.occurred_at at, o.reason reason
      FROM surviving_opt_outs o WHERE o.channel='email' AND o.destination_hash IN (SELECT value FROM json_each(?1))
      UNION
      SELECT CASE WHEN s.provider_event_id LIKE 'integration:%' THEN 'block'
          WHEN s.cause IN ('recipient-unsubscribe','provider-unsubscribe','unsubscribe','complaint','complained') THEN 'complaint'
          WHEN s.cause IN (${quoted(deliveryReasons)}) THEN 'delivery' ELSE 'block' END,
        s.occurred_at, s.cause
      FROM contact_suppressions s WHERE s.channel='email' AND s.destination_hash IN (SELECT value FROM json_each(?1))
      UNION SELECT 'stop', r.asked_at, 'reader-stop' FROM reader_stops r WHERE r.destination_hash IN (SELECT value FROM json_each(?1))
    ) WHERE kind<>'stop' OR NOT EXISTS(SELECT 1 FROM json_each(?2) j WHERE ${rejoinedSql('j.value', 'at')}) ORDER BY at DESC`)
    .bind(JSON.stringify(hashes), JSON.stringify(emails)).all<{ kind: string; at: number; reason: string }>();
  // A suppression the reader caused is their own stop, and it holds until Mango lifts it.
  const rows = results.map(row => ({ ...row, kind: row.kind === 'complaint' ? 'stop' as const : row.kind as Restriction['kind'] }));
  // An earlier tool's list that names somebody who had stopped here only repeats that stop: it says nothing newer about them.
  const carried = (row: Restriction) => row.kind === 'stop' && row.reason.startsWith('import-unsubscribed');
  return rows.some(row => row.kind === 'stop' && !carried(row)) ? rows.filter(row => !carried(row)) : rows;
}
