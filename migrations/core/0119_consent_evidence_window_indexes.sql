-- mango.audiences.list counts confirmed opt-ins by confirmation and submission time; read them without scanning every consent record.
CREATE INDEX consent_evidence_channel_confirmed_idx ON consent_evidence(channel, confirmed_at);
CREATE INDEX consent_evidence_channel_occurred_idx ON consent_evidence(channel, occurred_at);
