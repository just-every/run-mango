/** Only a certain refusal before the provider took the email may release a claim. A public
 * sign-up is then sent by confirmation-resume.ts. Other captures already answered their caller
 * with the refusal, and RER's relay needs the visitor's own check again, so neither is resent. */
export async function recordConfirmationDeferral(db: D1Database, consentId: string, retryAt: Date, resumes = true) {
 const id=`${consentId}_confirmation`,now=Date.now(),at=retryAt.toISOString();
 await db.batch([
  db.prepare(`INSERT INTO contact_history(id,contact_id,kind,detail,occurred_at,created_at,updated_at)
   SELECT ?,contact_id,'confirmation-deferred',CASE WHEN ? AND EXISTS(SELECT 1 FROM audience_signup_requests WHERE id=e.id) THEN ? ELSE ? END,?,?,?
   FROM consent_evidence e WHERE id=? ON CONFLICT(id) DO UPDATE SET detail=excluded.detail,updated_at=excluded.updated_at`)
   .bind(`${id}:deferred`,resumes?1:0,
    `The confirmation email is waiting and has not been sent. Mango sends it by itself after ${at}, for up to a day after the sign-up.`,
    `Email confirmation was not handed to the provider. A fresh consent request may be attempted after ${at}.`,now,now,now,consentId),
  db.prepare('DELETE FROM consent_handoff_claims WHERE id=?').bind(id),
 ]);
}
