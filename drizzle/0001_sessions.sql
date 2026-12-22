CREATE TABLE IF NOT EXISTS harborstep_sessions (
  id uuid PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS harborstep_sessions_expiry ON harborstep_sessions (expires_at);
