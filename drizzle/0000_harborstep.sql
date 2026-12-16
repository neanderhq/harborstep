DO $harborstep$
DECLARE
  upgrading_identity boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('harborstep_schema_migrations'));
  CREATE TABLE IF NOT EXISTS harborstep_workspace (
    id integer PRIMARY KEY CHECK (id = 1),
    revision bigint NOT NULL DEFAULT 0,
    data jsonb NOT NULL
  );
  CREATE TABLE IF NOT EXISTS harborstep_leads (
    email text PRIMARY KEY CHECK (email = lower(email)),
    name text NOT NULL
  );
  SELECT NOT EXISTS (
    SELECT 1 FROM pg_attribute WHERE attrelid = 'harborstep_leads'::regclass
      AND attname = 'subject' AND NOT attisdropped
  ) INTO upgrading_identity;
  ALTER TABLE harborstep_leads ADD COLUMN IF NOT EXISTS subject text;
  ALTER TABLE harborstep_leads ADD COLUMN IF NOT EXISTS first_publisher boolean NOT NULL DEFAULT false;
  CREATE UNIQUE INDEX IF NOT EXISTS harborstep_single_publisher ON harborstep_leads (first_publisher)
    WHERE first_publisher;
  CREATE UNIQUE INDEX IF NOT EXISTS harborstep_lead_subject ON harborstep_leads (subject);
  IF upgrading_identity THEN
    UPDATE harborstep_workspace
    SET data = jsonb_set(data, '{projects}', COALESCE((
      SELECT jsonb_agg(jsonb_set(project, '{contacts}', COALESCE((
        SELECT jsonb_object_agg(address, 'legacy:' || subject)
        FROM jsonb_each_text(project->'contacts') AS contact(address, subject)
      ), '{}'::jsonb)) ORDER BY ordinal)
      FROM jsonb_array_elements(data->'projects') WITH ORDINALITY AS entry(project, ordinal)
    ), '[]'::jsonb)), revision = revision + 1;
  END IF;
  INSERT INTO harborstep_workspace (id, data)
  VALUES (1, '{"plans":[],"projects":[],"invites":[],"mail":[]}')
  ON CONFLICT (id) DO NOTHING;
END;
$harborstep$;
