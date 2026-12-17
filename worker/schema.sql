CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  owner_hash TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  roster TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS payment_profiles (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL,
  version TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (room_id, member_id)
);

CREATE TABLE IF NOT EXISTS shared_trip_bases (
  room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
  snapshot TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shared_trip_edits (
  room_id TEXT NOT NULL REFERENCES shared_trip_bases(room_id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  operation TEXT NOT NULL,
  actor TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (room_id, sequence),
  UNIQUE (room_id, operation)
);

CREATE TABLE IF NOT EXISTS sharing_accounts (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL UNIQUE
);
