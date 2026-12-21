-- A form-receipt trace needs proof that this Worker recorded every POST that
-- named the view. One row per /subscribe or landing POST that named a known
-- view and could still answer 202 or capture, in any mode. It holds no
-- identity. A trace needs exactly one row for the view.
CREATE TABLE signup_form_uses (
  id INTEGER PRIMARY KEY,
  view_id INTEGER NOT NULL REFERENCES signup_form_views(id)
);
CREATE INDEX signup_form_uses_view ON signup_form_uses(view_id);

-- Only views issued in the current epoch can be traced. Earlier views and
-- views from a Worker without this column keep NULL. When such a Worker issues
-- a view, the epoch advances, so every earlier view becomes unknown too. An
-- operator advances it after any return or restore.
CREATE TABLE signup_trace_epoch (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  epoch INTEGER NOT NULL
);
INSERT INTO signup_trace_epoch(id, epoch) VALUES (1, 1);
ALTER TABLE signup_form_views ADD COLUMN trace_epoch INTEGER;
CREATE TRIGGER signup_form_views_unrecorded
AFTER INSERT ON signup_form_views
WHEN NEW.trace_epoch IS NULL
BEGIN
  UPDATE signup_trace_epoch SET epoch = epoch + 1 WHERE id = 1;
END;
