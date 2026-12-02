CREATE TABLE newsletter_first_content (
  id TEXT PRIMARY KEY CHECK (id = 'newsletter'),
  list_name TEXT NOT NULL,
  sender_name TEXT,
  reply_to_email TEXT,
  physical_address TEXT,
  created_by TEXT NOT NULL
);
