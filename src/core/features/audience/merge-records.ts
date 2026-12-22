/** A tag set or removed by hand stays with the person. The survivor's own tags win. Run this
 * before the profiles are joined, while the survivor's profile tags are still its own. */
export const mergeTagStatement = (db: D1Database, survivor: string, merged: string) =>
  db.prepare(`INSERT INTO contact_tag_overrides(contact_id,tag,present)
    SELECT ?1,o.tag,o.present FROM contact_tag_overrides o WHERE o.contact_id=?2 AND (o.present=1 OR NOT EXISTS (
      SELECT 1 FROM integration_contact_profiles p, json_each(p.tags_json) t WHERE p.contact_id=?1 AND t.value=o.tag))
    ON CONFLICT(contact_id,tag) DO NOTHING`).bind(survivor, merged);

/** Records of the person that deleting the merged contact would strand or remove. */
export function mergeRecordStatements(db: D1Database, survivor: string, merged: string) {
  return [
    ...['paid_subscriptions', 'operator_privacy_requests', 'woocommerce_flow_enrollments', 'integration_events', 'integration_suppression_sources', 'reader_address_changes']
      .map(table => db.prepare(`UPDATE ${table} SET contact_id=? WHERE contact_id=?`).bind(survivor, merged)),
    ...segmentStatements(db, survivor, merged),
    ...referralStatements(db, survivor, merged),
    // The address is the survivor's now. Deleting the contact while it names one erases that address's integration blocks.
    db.prepare('UPDATE contacts SET email=NULL WHERE id=?').bind(merged),
  ];
}

/** A saved segment may name its people. An integration's segment also keeps them as members. */
function segmentStatements(db: D1Database, survivor: string, merged: string) {
  return [
    db.prepare(`INSERT INTO integration_segment_members(segment_id,contact_id)
      SELECT segment_id,?1 FROM integration_segment_members WHERE contact_id=?2 ON CONFLICT DO NOTHING`).bind(survivor, merged),
    db.prepare(`UPDATE audience_segments SET inclusion_rule_json=replace(inclusion_rule_json,?1,?2),
      exclusion_rules_json=replace(exclusion_rules_json,?1,?2),updated_at=max(unixepoch()*1000,updated_at+1)
      WHERE instr(inclusion_rule_json,?1) OR instr(exclusion_rules_json,?1)`).bind(JSON.stringify(merged), JSON.stringify(survivor)),
  ];
}

/** Link codes are unique, so the survivor holds a marked copy until the merged link is gone. */
const held = 'merging:';
function referralStatements(db: D1Database, survivor: string, merged: string) {
  return [
    ...[
      `INSERT INTO subscriber_referral_links(contact_id,code,created_at)
        SELECT ?1,'${held}'||code,created_at FROM subscriber_referral_links WHERE contact_id=?2 ON CONFLICT(contact_id) DO NOTHING`,
      // Nobody refers themselves, and one confirmed reader is credited once.
      'DELETE FROM subscriber_referrals WHERE referrer_id IN (?1,?2) AND referred_id IN (?1,?2)',
      `DELETE FROM subscriber_referrals WHERE referred_id=?2 AND confirmed_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM subscriber_referrals kept WHERE kept.referred_id=?1 AND kept.confirmed_at IS NOT NULL)`,
      'UPDATE subscriber_referrals SET referred_id=?1 WHERE referred_id=?2',
      'UPDATE subscriber_referrals SET referrer_id=?1 WHERE referrer_id=?2',
      // One reward per milestone: an attempted one stands in for one still waiting to be sent.
      `DELETE FROM subscriber_referral_awards WHERE referrer_id=?1 AND state='queued'
        AND milestone_id IN (SELECT milestone_id FROM subscriber_referral_awards WHERE referrer_id=?2 AND state<>'queued')`,
      `UPDATE subscriber_referral_awards SET referrer_id=?1 WHERE referrer_id=?2
        AND milestone_id NOT IN (SELECT milestone_id FROM subscriber_referral_awards WHERE referrer_id=?1)`,
    ].map(sql => db.prepare(sql).bind(survivor, merged)),
    db.prepare('DELETE FROM subscriber_referral_links WHERE contact_id=?').bind(merged),
    db.prepare(`UPDATE subscriber_referral_links SET code=substr(code,${held.length + 1})
      WHERE contact_id=? AND substr(code,1,${held.length})='${held}'`).bind(survivor),
  ];
}
