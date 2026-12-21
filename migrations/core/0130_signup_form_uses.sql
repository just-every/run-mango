-- A form-receipt trace needs proof that this Worker recorded every POST that
-- named the view. One row per /subscribe or landing POST that named a known
-- view and could still answer 202 or capture, in any mode. It holds no
-- identity. A trace needs exactly one row for the view.
CREATE TABLE signup_form_uses (
  id INTEGER PRIMARY KEY,
  view_id INTEGER NOT NULL REFERENCES signup_form_views(id)
);
CREATE INDEX signup_form_uses_view ON signup_form_uses(view_id);

-- Epoch zero needs no seed row. The first invalidation creates the counter.
-- Its value travels with the views, including advances since the last view.
CREATE TABLE signup_trace_epoch (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  epoch INTEGER NOT NULL
);
ALTER TABLE signup_form_views ADD COLUMN trace_epoch INTEGER;
CREATE TRIGGER signup_form_views_unrecorded
AFTER INSERT ON signup_form_views
WHEN NEW.trace_epoch IS NULL
BEGIN
  INSERT INTO signup_trace_epoch(id, epoch) VALUES (1, 1)
    ON CONFLICT(id) DO UPDATE SET epoch = epoch + 1;
END;

-- An archive cannot prove what happened to a view after export. Record the
-- last imported view locally in the publication transaction. New views get
-- larger INTEGER PRIMARY KEYs. Neither the views nor their epochs change.
CREATE TABLE signup_trace_restore (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_view_id INTEGER NOT NULL
);
CREATE TRIGGER signup_trace_restored
AFTER UPDATE OF import_job ON rer_portability_state
WHEN OLD.import_job IS NOT NULL AND NEW.import_job IS NULL AND OLD.applying = 1
  AND EXISTS (SELECT 1 FROM rer_portability_jobs WHERE id = OLD.import_job AND phase = 'complete')
BEGIN
  INSERT INTO signup_trace_restore(id, last_view_id)
    VALUES (1, COALESCE((SELECT MAX(id) FROM signup_form_views), 0))
    ON CONFLICT(id) DO UPDATE SET last_view_id = excluded.last_view_id;
END;
