BEGIN;
CREATE TABLE IF NOT EXISTS harborstep_workspace (
  id integer PRIMARY KEY CHECK (id = 1),
  revision bigint NOT NULL DEFAULT 0,
  data jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS harborstep_leads (
  email text PRIMARY KEY CHECK (email = lower(email)),
  name text NOT NULL
);
INSERT INTO harborstep_workspace (id, data)
VALUES (1, '{"plans":[],"projects":[],"invites":[],"mail":[]}')
ON CONFLICT (id) DO NOTHING;
COMMIT;
