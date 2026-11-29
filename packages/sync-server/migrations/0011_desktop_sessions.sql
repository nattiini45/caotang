-- One row per live desktop session. Signing out on that device has to end exactly the
-- ticket it presents: the ticket names its session id, every protected call checks the row is still here, and the desktop's
-- own logout deletes it. Sign out everywhere advances the account's session revision as before and also clears these rows.
CREATE TABLE desktop_sessions (
  session_id TEXT PRIMARY KEY CHECK (length(session_id) BETWEEN 22 AND 64),
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE INDEX desktop_sessions_account ON desktop_sessions (account_id);
