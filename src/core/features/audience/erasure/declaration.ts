import {REPLAY_WINDOW_MS} from '@/vendor/base/agent-door/erasure.ts';
import {portableHash} from '../portable-hashes';
import {recipientReasons} from '../public-resubscribe-policy';
import type {ErasureScope} from './types';
export type ErasureTable={table:string;where?:(s:ErasureScope)=>{sql:string;params:unknown[]};literal?:boolean;mode?:'audit'|'recipient'|'redact'|'contact-data'|'invalidate-campaign'|'invalidate-recipient';
  /** A restriction erasure keeps: the assignments that detach each selected row instead of deleting it. */
  retain?:string;
  /** Why a table that names no contact is kept whole. Erasure steps past it without reading its rows. */
  kept?:string};
/** A restriction erasure keeps holds no free text (CONT-013): its reason or cause stays only when it is
 * one of Mango's own codes. The owner's integration door takes any reason, which can name the person,
 * so any other reason becomes this owner block, still a restriction no recipient can clear (CONT-027). */
export const ownerBlock='owner-block';
const codes=[...recipientReasons,'erasure-opt-out',ownerBlock,'unsubscribed','sample-import','import-suppressed','import-cleaned-or-bounced','import-sms-suppression','import-source-suppression',
  'hard','hard-bounce','complaint','complained','suppressed','provider-suppression','three-consecutive-soft-bounces',
  ...['stop','stopall','end','quit','cancel','unsubscribe','optout','revoke'].map(action=>`sms-reply:${action}`)];
// Generated suffixes: an import's ULID or plan fingerprint, and an SMS reply's digest. Each is checked
// by its exact length and characters, since D1 caps a GLOB pattern at 50 bytes.
const generated:[string,number,string][]=[...['import-unsubscribed:','import-suppressed:'].flatMap((prefix):[string,number,string][]=>[[prefix,26,'0-9A-Z'],[prefix,16,'0-9a-f']]),['sms-inbound:',64,'0-9a-f']];
export const restrictionCodeSql=(column:string)=>`(${column} IN (${codes.map(code=>`'${code}'`).join(',')}) OR ${generated.map(([prefix,length,characters])=>
  `(substr(${column},1,${prefix.length})='${prefix}' AND length(${column})=${prefix.length+length} AND substr(${column},${prefix.length+1}) NOT GLOB '*[^${characters}]*')`).join(' OR ')})`;
const set=(column:string,values:string[])=>({sql:`${column} IN (SELECT value FROM json_each(?))`,params:[JSON.stringify(values)]});
const contact=(table:string,column='contact_id'):ErasureTable=>({table,where:s=>set(column,s.ids)});
const recipient=(table:string):ErasureTable=>({table,where:s=>({sql:'recipient_step_id IN (SELECT id FROM recipient_steps WHERE contact_id IN (SELECT value FROM json_each(?)))',params:[JSON.stringify(s.ids)]}),literal:true});
/** Mango's complete contact cascade, in dependency order. Base import custody is
 * withdrawn as whole jobs because the shared helper cannot select source-only rows.
 * Independent operator identities/authentication, hash-only opt-outs and suppressions are kept. */
// An unmatched provider fact belongs to the contact when its destination is one
// of the contact's own addresses or phones, as stored or in older phone formatting.
const destination="(CASE WHEN instr(json_extract(detail_json,'$.destination'),'@')>0 THEN lower(json_extract(detail_json,'$.destination')) ELSE replace(replace(replace(replace(replace(json_extract(detail_json,'$.destination'),' ',''),'(',''),')',''),'-',''),'.','') END)";
const custody=(table:string):ErasureTable=>({table,where:s=>set('job_id',s.jobs)});
// Base requires these children to be removed by its parent-delete triggers.
export const importJobCascadeChildren=['ik_d1_custody_states','ik_d1_stream_origins'] as const;
const portableHashes:ErasureTable={table:'audience_portable_hashes',where:s=>({sql:'(destination_hash IN (SELECT value FROM json_each(?)) OR portable_hash IN (SELECT value FROM json_each(?))) AND NOT EXISTS(SELECT 1 FROM surviving_opt_outs o WHERE o.destination_hash=audience_portable_hashes.destination_hash) AND NOT EXISTS(SELECT 1 FROM contact_suppressions c WHERE c.destination_hash=audience_portable_hashes.destination_hash)',params:[JSON.stringify(s.hashes),JSON.stringify([...s.emails,...s.phones].map(portableHash))]})};
export const contactErasureTables:ErasureTable[]=[
  ...['ik_d1_preparation_receipts','ik_d1_staging_headers','ik_d1_staging_chunks','ik_d1_staging_originals','ik_d1_staging_index','ik_d1_staging_pages'].map(table=>({table,where:(s:ErasureScope)=>set('stage_id',s.stages)})),
  {table:'ik_d1_staging',where:s=>set('id',s.stages)},
  // Whole affected jobs are withdrawn, including no-effect source rows. Native
  // surviving contacts stay intact; stale resume/undo receipts become invalid.
  ...['ik_d1_native_staging_values','ik_d1_native_staging_index'].map(table=>({table,where:(s:ErasureScope)=>({sql:'stage_id IN (SELECT id FROM ik_d1_native_staging WHERE job_id IN (SELECT value FROM json_each(?)))',params:[JSON.stringify(s.jobs)]})})),
  ...['ik_d1_native_staging','ik_d1_creation_plans','ik_d1_reversal_reports','ik_d1_stream_pages','ik_d1_indexed_jobs','ik_d1_plan_index','ik_d1_plan_chunks','ik_d1_original_chunks','ik_d1_entries','ik_d1_history','ik_provenance','ik_sources','ik_originals','ik_original_sets','ik_stages','ik_batches','ik_d1_custody_revisions'].map(custody),
  {table:'ik_targets',literal:true,where:s=>set('id',s.ids)},
  {table:'ik_jobs',where:s=>set('id',s.jobs)},
  {table:'ik_d1_streams',where:s=>set('id',s.streams)},
  {table:'proposal_evidence_items',literal:true,where:s=>({sql:'source_record_id IN (SELECT source_record_id FROM source_activities WHERE contact_id IN (SELECT value FROM json_each(?)))',params:[JSON.stringify(s.ids)]})},
  {table:'commerce_refunds',literal:true,where:s=>({sql:'contact_id IN (SELECT value FROM json_each(?)) OR provider_order_id IN (SELECT provider_order_id FROM commerce_orders WHERE contact_id IN (SELECT value FROM json_each(?)))',params:[JSON.stringify(s.ids),JSON.stringify(s.ids)]})},{...contact('commerce_orders'),literal:true},
  recipient('open_estimate_facts'),recipient('open_tracking_tokens'),recipient('link_click_facts'),recipient('tracked_links'),recipient('attribution_facts'),recipient('external_cost_facts'),recipient('delivery_facts'),
  {table:'provider_fact_inbox',literal:true,where:s=>({sql:"json_extract(detail_json,'$.destinationHash') IN (SELECT value FROM json_each(?)) OR "+destination+" IN (SELECT value FROM json_each(?)) OR provider_message_id IN (SELECT provider_message_id FROM recipient_steps WHERE contact_id IN (SELECT value FROM json_each(?))) OR mango_reference IN (SELECT id FROM recipient_steps WHERE contact_id IN (SELECT value FROM json_each(?)))",params:[JSON.stringify(s.hashes),JSON.stringify([...s.emails,...s.phones]),JSON.stringify(s.ids),JSON.stringify(s.ids)]})},
  {...contact('recipient_steps'),mode:'recipient',literal:true},contact('campaign_revision_candidates'),
  contact('commerce_privacy_controls'),{...contact('commerce_observations'),literal:true},{...contact('source_activities'),literal:true},{...contact('source_records'),literal:true},
  {table:'public_token_rate_limits',where:s=>({sql:'token_digest IN (SELECT token_digest FROM public_action_tokens WHERE contact_id IN (SELECT value FROM json_each(?)) UNION SELECT token_digest FROM consent_confirmations WHERE contact_id IN (SELECT value FROM json_each(?)))',params:[JSON.stringify(s.ids),JSON.stringify(s.ids)]})},
  contact('sms_frequency_claims'),contact('sms_service_messages'),contact('sms_inbound_receipts'),contact('consent_handoff_claims'),
  contact('public_action_tokens'),contact('consent_confirmations'),contact('contact_bounce_facts'),contact('contact_bounce_states'),
  {...contact('sms_compliance_replies'),literal:true},contact('contact_import_rows'),
  {table:'audience_signup_requests',where:s=>set('destination_hash',s.signupHashes)},
  {table:'oa_limits',where:s=>{const keys=set('key',[...s.signupHashes.flatMap(hash=>[`signup-email:${hash}`,`signup-sms:${hash}`]),...s.networkKeys.flatMap(key=>[key,key.replace('signup:','signup-kiosk:'),key.replace('signup:','signup-refused:'),key.replace('signup:','signup-landing-read:'),key.replace('signup:','signup-paid:'),key.replace('signup-block:','signup-block-minute:')])]);return {sql:`(${keys.sql} OR EXISTS(SELECT 1 FROM json_each(?) h WHERE key>='signup-seen:'||h.value||':' AND key<'signup-seen:'||h.value||';'))`,params:[...keys.params,JSON.stringify(s.signupHashes)]};}},
  {table:'rer_mail_development_outbox',literal:true,where:s=>({sql:"EXISTS(SELECT 1 FROM json_tree(message,'$.to') t WHERE t.type='text' AND lower(t.atom) IN (SELECT value FROM json_each(?)))",params:[JSON.stringify(s.emails)]})},
  // An archive move-in that brought the contact in withdraws its whole original archive;
  // the entry list (paths and hashes) stays, and imported history keeps only redacted text.
  {table:'move_in_archive_chunks',where:s=>({sql:'archive_id IN (SELECT id FROM move_in_archives WHERE audience_plan IN (SELECT value FROM json_each(?)) OR audience_stream IN (SELECT value FROM json_each(?)))',params:[JSON.stringify(s.plans),JSON.stringify(s.streams)]})},
  {table:'move_in_content',literal:true,mode:'redact'},
  {table:'audience_import_plan_chunks',where:s=>({sql:'fingerprint IN (SELECT value FROM json_each(?))',params:[JSON.stringify(s.plans)]})},
  {table:'audience_import_plan_contacts',where:s=>set('fingerprint',s.plans)},
  {table:'audience_import_plans',literal:true,where:s=>({sql:'fingerprint IN (SELECT value FROM json_each(?))',params:[JSON.stringify(s.plans)]})},
  // The plan index cascades with its header, after every body chunk was fenced.
  {table:'audience_segments',literal:true,mode:'redact'},
  {table:'campaigns',literal:true,mode:'redact'},
  {table:'campaign_revisions',literal:true,mode:'redact'},
  {table:'campaign_templates',literal:true,mode:'redact'},
  {table:'newsletter_archive',literal:true,mode:'redact'},
  {table:'campaign_followups',literal:true,mode:'redact'},
  {table:'campaign_draft_step_settings',literal:true,mode:'redact'},
  ...['audience_source_authority','commerce_source_coverage','source_syncs','source_sync_runs','source_sync_cursors','commerce_source_capabilities','campaign_channel_pauses','campaign_revision_links','campaign_steps','proposal_forecasts','campaign_audiences','campaign_checks','campaign_state_transitions','proposal_audiences','proposals','proposal_exclusions','proposal_steps','provider_outages','proposal_transitions','design_jobs'].map(table=>({table,literal:true,mode:'redact' as const})),
  // State-only consequences run as bounded, PK-fenced pages after literal edits.
  {table:'campaigns',mode:'invalidate-campaign',where:()=>({sql:"state<>'erasure-invalidated' AND active_revision_id IN (SELECT id FROM campaign_revisions WHERE state='erasure-invalidated')",params:[]})},
  {table:'recipient_steps',mode:'invalidate-recipient',where:()=>({sql:"transport_disposition='queued' AND revision_id IN (SELECT id FROM campaign_revisions WHERE state='erasure-invalidated')",params:[]})},
  {table:'lifecycle_audit_entries',literal:true,mode:'audit',where:s=>({sql:'(entity_type=\'contact\' AND entity_id IN (SELECT value FROM json_each(?))) OR actor_id IN (SELECT value FROM json_each(?))',params:[JSON.stringify(s.ids),JSON.stringify(s.ids)]})},
  // Shared file names, capture descriptions and historical prose can name a
  // different erased contact. Keep surviving consent, redact only its literals.
  ...['audience_import_observations','consent_capture_metadata','consent_evidence','contact_history'].map(table=>({...contact(table),literal:true,mode:'contact-data' as const})),
  // A suppression stays a suppression (CONT-013): its hash, channel, cause and time remain, detached
  // from the contact. Its event identity can name an import file, so it keeps only whether an
  // integration's owner recorded it, which no recipient can clear (recipientSuppression). A cause in
  // the owner's own words becomes the owner block.
  {table:'contact_suppressions',where:s=>({sql:'contact_id IN (SELECT value FROM json_each(?)) OR destination_hash IN (SELECT value FROM json_each(?))',params:[JSON.stringify(s.ids),JSON.stringify(s.hashes)]}),
    retain:`contact_id=NULL,provider_event_id=CASE WHEN provider_event_id LIKE 'integration:%' THEN 'integration:erased:'||id END,cause=CASE WHEN ${restrictionCodeSql('cause')} THEN cause ELSE '${ownerBlock}' END`},
  // An address's portable identity stays while an opt-out or detached suppression
  // survives, so that restriction still leaves through the export (import-opt-out-lines).
  // Match the portable value too: prior mappings may use another installation's
  // hash as their key. Derive it here so already-pending erasure scopes work too.
  portableHashes,
  contact('mango_audience_hashes'),contact('mango_import_revisions'),contact('contact_email_addresses'),contact('contact_phones'),
  {table:'contact_merges',where:s=>({sql:'survivor_contact_id IN (SELECT value FROM json_each(?)) OR merged_contact_id IN (SELECT value FROM json_each(?))',params:[JSON.stringify(s.ids),JSON.stringify(s.ids)]})},
  // Append stages: persisted erasure cursors depend on every earlier index.
  contact('list_growth_attribution'),
  contact('operator_privacy_requests'),
  {...contact('imported_engagement_facts'),literal:true,mode:'contact-data'},
  contact('move_in_contact_history'),
  contact('paid_subscriptions'),
  {table:'audience_exclusion_settings',literal:true,mode:'redact'},
  contact('woocommerce_flow_enrollments'),
  {table:'analytics_settings',literal:true,mode:'redact'},
  {table:'opt_in_modes',literal:true,mode:'redact'},
  {table:'link_host_exclusions',literal:true,mode:'redact'},
  {table:'link_host_sources',literal:true,mode:'redact'},
  {table:'link_host_source_versions',literal:true,mode:'redact'},
  // Operator-only delivery markers contain no contact data: erasure is a no-op.
  {table:'sender_renewal_deliveries',where:()=>({sql:'0',params:[]})},
  // Aggregate saved reports and operator-only schedules have no contact data.
  ...['insight_saved_reports','insight_report_schedules','insight_report_deliveries'].map(table=>({table,where:()=>({sql:'0',params:[]})})),
  // Inbound connection secrets and address-free replay digests hold no contact records.
  ...['review_loyalty_connections','review_loyalty_receipts'].map(table=>({table,where:()=>({sql:'0',params:[]})})),
  // Sending account authority has no contact records; retain it through contact erasure.
  ...['sending_connection','sending_proposals'].map(table=>({table,where:()=>({sql:'0',params:[]})})),
  {...contact('incumbent_consent_links'),literal:true,mode:'contact-data'},
  {table:'flow_draft_revisions',literal:true,mode:'redact'},
  {table:'contact_property_definitions',literal:true,mode:'redact'},
  {...contact('contact_bulk_items'),retain:'contact_id=NULL'},
  {...contact('contact_tag_overrides'),literal:true,mode:'contact-data'},
  {...contact('contact_topic_memberships'),literal:true,mode:'contact-data'},
  {table:'contact_bulk_jobs',literal:true,mode:'redact'},
  // Keep the existing reconciliation pass at its durable stage index.
  portableHashes,
  contact('subscriber_preferences'), {...contact('subscriber_topic_opt_outs'),literal:true,mode:'contact-data'},
  {table:'signup_landing_pages',literal:true,mode:'redact'},
  // The foreign key deletes this link with its consent evidence.
  {table:'signup_landing_captures',where:()=>({sql:'0',params:[]})},
  contact('global_holdout_contacts'),
  {table:'global_holdouts',where:()=>({sql:'0',params:[]})},
  {table:'subscriber_referrals',where:s=>({sql:'referrer_id IN (SELECT value FROM json_each(?)) OR referred_id IN (SELECT value FROM json_each(?))',params:[JSON.stringify(s.ids),JSON.stringify(s.ids)]})},
  contact('subscriber_referral_awards','referrer_id'),
  contact('subscriber_referral_links'),
  {table:'subscriber_referral_milestones',literal:true,mode:'redact'},
  // Recurrence stores only schedule settings and references to the campaigns above.
  ...['campaign_recurrences','campaign_recurrence_drafts'].map(table=>({table,where:()=>({sql:'0',params:[]})})),
  {table:'newsletter_sponsorships',literal:true,mode:'redact'},
  {table:'signup_form_revisions',literal:true,mode:'redact'},
  // The switch-on comparison links people by address row, which its foreign keys and trigger
  // (migration 0132) release with the address. Its written words are redacted here. A load held
  // for approval still carries its rows, so the held request goes with anyone it names. A tag
  // change held for approval names people by contact ID and goes the same way.
  ...['switchon_proposals','switchon_needs','switchon_loads','switchon_messages'].map(table=>({table,literal:true,mode:'redact' as const})),
  ...['switchon_people','switchon_copies'].map(table=>({table,where:()=>({sql:'0',params:[]})})),
  // A held reader request carries what the reader wrote, so it goes with the reader it is about.
  // The person who approved it can be a reader too. Erasing them leaves requests about others in place.
  {table:'agent_door_approvals',where:s=>({sql:"json_extract(saved,'$.tool')='mango.switchon.load' AND EXISTS(SELECT 1 FROM json_each(?) WHERE instr(lower(saved),lower(value))>0) OR json_extract(saved,'$.tool') IN ('mango.subscribers.stop_all','mango.subscribers.signup','mango.subscribers.move_address','mango.subscribers.set_preferences') AND EXISTS(SELECT 1 FROM json_each(saved,'$.args') a JOIN json_each(?) e ON lower(trim(a.value))=lower(e.value) WHERE a.key IN ('email','old_email','new_email','written_from')) OR json_extract(saved,'$.tool')='mango.contacts.tag' AND EXISTS(SELECT 1 FROM json_each(saved,'$.args.people.ids') WHERE value IN (SELECT value FROM json_each(?)))",params:[JSON.stringify(s.emails),JSON.stringify(s.emails),JSON.stringify(s.ids)]})},
  // The owner's own words can name a person. Flow runs and usage hold none.
  {table:'customer_reasons',literal:true,mode:'redact'},
  // An agent's held or reviewed opt-out keeps the address it named.
  ...['agent_door_approvals','agent_door_reviews'].map(table=>({table,literal:true,mode:'redact' as const})),
  // This table also has no rowid to page by.
  {table:'agent_door_standing_approvals',kept:'A lasting yes names its owner and a kind of send, never a contact.'},
  // A move names two addresses, and the other one can be this person's. The hashed stops in reader_stops stay.
  {table:'reader_address_changes',where:s=>({sql:'contact_id IN (SELECT value FROM json_each(?)) OR from_email IN (SELECT value FROM json_each(?)) OR to_email IN (SELECT value FROM json_each(?))',params:[JSON.stringify(s.ids),JSON.stringify(s.emails),JSON.stringify(s.emails)]})},
  // An import an agent prepared goes whole while its files still name the person. A finished one keeps
  // counts and the owner's answers, whose words are redacted.
  ...['agent_import_plan_chunks','agent_import_plan_contacts'].map(table=>({table,where:(s:ErasureScope)=>set('fingerprint',s.plans)})),
  {table:'agent_import_plans',literal:true,where:s=>set('fingerprint',s.plans)},
  // Saved blocks and the copies placed in emails hold what the owner wrote, which can name a person.
  ...['reusable_email_blocks','reusable_email_block_placements'].map(table=>({table,literal:true,mode:'redact' as const})),
  // Another application's segment keeps its own copy of the name. It must stay unique, so it is replaced whole.
  {table:'integration_segments',literal:true,retain:"name='[erased] '||segment_id"},
  // A saved answer repeats what the call named, such as a draft's name. It goes whole, the way heldCallErasure
  // closes one, and a repeat answers subject_erased. The agent's own key stays, or a repeat would run again.
  {table:'agent_door_calls',literal:true,retain:`state='refused',outcome='{"outcome":"refused","decision":null,"code":"subject_erased"}',expires_at=coalesce(expires_at,CAST(strftime('%s','now') AS INTEGER)*1000+${REPLAY_WINDOW_MS})`},
];
