CREATE TABLE brand_kit (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  kit_json TEXT NOT NULL CHECK (json_valid(kit_json)),
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
