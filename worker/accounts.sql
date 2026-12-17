CREATE TABLE IF NOT EXISTS auth_accounts (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  salt TEXT NOT NULL,
  verifier TEXT NOT NULL,
  room_seed TEXT NOT NULL,
  recovery_hash TEXT,
  auth_version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES auth_accounts(id) ON DELETE CASCADE,
  auth_version INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS auth_sessions_expiry ON auth_sessions(expires_at);
CREATE INDEX IF NOT EXISTS auth_sessions_account ON auth_sessions(account_id);

CREATE TABLE IF NOT EXISTS auth_legacy_memberships (
  room_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  account_id TEXT NOT NULL,
  PRIMARY KEY (room_id, token_hash)
);

CREATE TABLE IF NOT EXISTS auth_migrations (
  name TEXT PRIMARY KEY
);

INSERT OR IGNORE INTO auth_legacy_memberships (room_id, token_hash, account_id)
SELECT id, owner_hash, owner_id FROM rooms
WHERE snapshot <> '' AND NOT EXISTS (SELECT 1 FROM auth_migrations WHERE name = 'accounts-v1');

INSERT OR IGNORE INTO auth_legacy_memberships (room_id, token_hash, account_id)
SELECT r.id, json_extract(m.value, '$.credential_hash'), json_extract(m.value, '$.id')
FROM rooms r, json_each(r.roster) m
WHERE r.snapshot <> '' AND json_extract(m.value, '$.credential_hash') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM auth_migrations WHERE name = 'accounts-v1');

INSERT OR IGNORE INTO auth_migrations (name) VALUES ('accounts-v1');
