import { expect } from '@playwright/test';
import { native, approved } from '../approval-binding/native';

/** A move that commits while a run holds the copy. The old address gets nothing, the new one gets it once. */
export async function proveMoveInFlight() {
  for (const moment of ['after preparation', 'just before handoff']) {
    const harness=await native(), {f}=harness;
    try {
      const campaign=await approved(f), send=()=>f.lifecycle.delivery.dispatchStep({...campaign,channel:'email'});
      const copy=()=>f.db.prepare('SELECT * FROM recipient_steps WHERE campaign_id=?').bind(campaign.campaignId).first<any>();
      const {contact_id:contact,destination:from}=await copy(), to=from.replace('recipient-','moved-'), now=Date.now(), before=f.outbound.length;
      const [table,when]=moment==='after preparation'?['INSERT ON sender_verification_inspections','EXISTS(SELECT 1 FROM recipient_steps WHERE outbound_request_json IS NOT NULL)']:['INSERT ON external_cost_facts','NEW.recipient_step_id IS NOT NULL'];
      await f.db.prepare(`CREATE TRIGGER move_in_flight AFTER ${table} WHEN ${when} AND NOT EXISTS(SELECT 1 FROM reader_address_changes) BEGIN
        INSERT INTO contact_email_addresses(id,contact_id,email,channel_status,channel_status_at,created_at,updated_at) VALUES('moved_email','${contact}','${to}','subscribed',${now},${now},${now});
        INSERT INTO consent_evidence(id,contact_id,channel,destination,brand_or_legal_sender,message_category,frequency_disclosure,destination_jurisdiction,capture_method,capture_source,consent_text,consent_version,occurred_at,confirmation_required,confirmed_at,created_at,updated_at)
          SELECT 'moved_consent',contact_id,channel,'${to}',brand_or_legal_sender,message_category,frequency_disclosure,destination_jurisdiction,'address-change',capture_source,consent_text,consent_version,${now},1,${now},${now},${now} FROM consent_evidence WHERE contact_id='${contact}';
        UPDATE contact_email_addresses SET channel_status='non-subscribed' WHERE email='${from}';
        UPDATE contacts SET email='${to}' WHERE id='${contact}';
        INSERT INTO reader_address_changes(id,contact_id,from_email,to_email,state,reason,requested_by,requested_at,updated_at) VALUES('move','${contact}','${from}','${to}','done','written-from-old-address','agent',${now},${now});
      END`).run();
      await send();
      expect(f.outbound,moment).toHaveLength(before);
      expect(await copy(),moment).toMatchObject({destination:to,transport_disposition:'queued',attempt_count:0,outbound_request_json:null,lease_token:null});
      await send();
      await send();
      expect(f.outbound.slice(before).flatMap(mail=>mail.to),moment).toEqual([to]);
      expect(JSON.stringify(f.outbound.at(-1)),moment).not.toContain(from);
      expect(await copy(),moment).toMatchObject({destination:to,transport_disposition:'accepted',attempt_count:1});
    } finally {await harness.dispose();}
  }
}
