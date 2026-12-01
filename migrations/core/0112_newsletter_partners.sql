CREATE TABLE newsletter_partners (
 id TEXT PRIMARY KEY,
 origin TEXT NOT NULL UNIQUE,
 name TEXT NOT NULL,
 offered INTEGER NOT NULL CHECK(offered IN (0,1)),
 pairing_cipher TEXT NOT NULL,
 incoming_reference TEXT NOT NULL UNIQUE,
 outgoing_reference TEXT NOT NULL,
 updated_at INTEGER NOT NULL
);
