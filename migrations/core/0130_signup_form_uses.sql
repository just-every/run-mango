-- One row per hosted or embedded /subscribe POST that named a known view and
-- could answer 202 or capture, including silent repeats and refusals. It holds
-- no identity. A trace needs exactly one row for the view. Rows with
-- submission=1 commit with that hour's 'submission' event, so a larger event
-- count since the view marks a POST an earlier Worker did not record.
CREATE TABLE signup_form_uses (
  id INTEGER PRIMARY KEY,
  view_id INTEGER NOT NULL REFERENCES signup_form_views(id),
  hour INTEGER NOT NULL,
  submission INTEGER NOT NULL CHECK (submission IN (0,1))
);
CREATE INDEX signup_form_uses_view ON signup_form_uses(view_id);
CREATE INDEX signup_form_uses_hour ON signup_form_uses(hour,view_id) WHERE submission=1;
