-- Apply after schema.sql and accounts.sql.
CREATE TABLE IF NOT EXISTS retired_accounts (
  id TEXT PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS auth_signup_attempts (
  key_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL UNIQUE REFERENCES auth_accounts(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS auth_signup_attempts_expiry ON auth_signup_attempts(expires_at);
CREATE INDEX IF NOT EXISTS rooms_by_owner ON rooms(owner_id);
CREATE INDEX IF NOT EXISTS payment_profiles_by_member ON payment_profiles(member_id);
