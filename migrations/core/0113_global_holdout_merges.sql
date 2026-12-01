CREATE INDEX contact_merges_survivor_time ON contact_merges (survivor_contact_id, occurred_at);
CREATE INDEX contact_merges_time ON contact_merges (occurred_at);

CREATE TRIGGER contact_merges_audience_generation AFTER INSERT ON contact_merges BEGIN
  UPDATE audience_source_authority SET generation = generation + 1 WHERE id = 1;
END;
