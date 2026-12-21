// History keys are relay-confirm:<26-character ULID>:<evidence id>.
// The older writer stamped both confirmation rows from list state. Retain
// those facts for review, without treating either timestamp as click proof.
export const relayPrefix = 'relay-confirm:';
export const evidenceOffset = relayPrefix.length + 27;

export function withoutRelayRequest(alias: 'e' | 'x' | 'consent_evidence' = 'e') {
  return `NOT EXISTS(SELECT 1 FROM contact_history relay
    WHERE relay.contact_id=${alias}.contact_id AND relay.kind='confirmation-relay-requested'
      AND relay.id GLOB '${relayPrefix}*' AND substr(relay.id,${evidenceOffset + 1})=${alias}.id)`;
}
