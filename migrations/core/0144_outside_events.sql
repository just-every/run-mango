-- Three indexes by time for mango.outside.list, which a company's agent reads every few minutes.
-- Each holds only what a reader did here, so a look after a large import or letter stays small.
CREATE INDEX outside_signups ON consent_evidence(confirmed_at)
 WHERE channel='email' AND capture_method IN ('hosted-signup-form','embedded-signup-form','exit-intent-popup','kiosk','landing-page','paid-checkout','reader-request');
CREATE INDEX outside_stops ON surviving_opt_outs(occurred_at)
 WHERE channel='email' AND reason IN ('recipient-unsubscribe','preference-unsubscribe','provider-unsubscribe','unsubscribe','complained','complaint');
CREATE INDEX outside_choices ON contact_history(occurred_at)
 WHERE kind IN ('subscriber-preferences','address-changed');
