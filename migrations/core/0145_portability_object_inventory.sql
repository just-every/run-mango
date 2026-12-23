-- Install the transfer bookkeeping for long asset lists before archive requests
-- are admitted, so refusing one never changes the destination's durable schema.
CREATE TABLE IF NOT EXISTS rer_portability_object_inventory(job TEXT NOT NULL REFERENCES rer_portability_jobs(id) ON DELETE CASCADE, chunk INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(job,chunk));
