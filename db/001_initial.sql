CREATE EXTENSION IF NOT EXISTS vector;
DO $$ BEGIN CREATE ROLE virallens_app NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE IF NOT EXISTS users (id uuid PRIMARY KEY, email text UNIQUE NOT NULL, password_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS sessions (token_hash text PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS account_state (owner_id uuid PRIMARY KEY REFERENCES users(id), revision integer NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS documents (id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id), name text NOT NULL, current_version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS versions (id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id), document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE, version integer NOT NULL, status text NOT NULL CHECK(status IN ('queued','processing','ready','partial','failed')), bytes bytea, size integer NOT NULL, pages integer, excluded_pages integer[] NOT NULL DEFAULT '{}', error text, attempts integer NOT NULL DEFAULT 0, lease_until timestamptz, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(document_id,version));
CREATE TABLE IF NOT EXISTS chunks (id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id), document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE, version_id uuid NOT NULL REFERENCES versions(id) ON DELETE CASCADE, page integer NOT NULL, ordinal integer NOT NULL, content text NOT NULL, embedding vector(768), embedding_model text, search tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED);
CREATE INDEX IF NOT EXISTS chunks_owner ON chunks(owner_id,document_id);
CREATE INDEX IF NOT EXISTS chunks_search ON chunks USING gin(search);
CREATE TABLE IF NOT EXISTS chat_sessions (id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, document_id uuid REFERENCES documents(id) ON DELETE CASCADE, title text NOT NULL DEFAULT 'New chat', revision integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS chat_sessions_owner_recent ON chat_sessions(owner_id,document_id,updated_at DESC);
CREATE TABLE IF NOT EXISTS messages (id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id), question text NOT NULL, answer jsonb NOT NULL, revision integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE messages ADD COLUMN IF NOT EXISTS session_id uuid;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='messages_session_id_fkey') THEN
  ALTER TABLE messages ADD CONSTRAINT messages_session_id_fkey FOREIGN KEY(session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE;
 END IF;
END $$;
WITH unassigned AS (
 SELECT m.owner_id,
  (SELECT (citation->>'documentId')::uuid FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m.answer->'citations')='array' THEN m.answer->'citations' ELSE '[]'::jsonb END) citation LIMIT 1) AS document_id,
  min(m.created_at) AS created_at,
  max(m.revision) AS revision,
  (array_agg(m.question ORDER BY m.created_at))[1] AS first_question
 FROM messages m WHERE m.session_id IS NULL GROUP BY m.owner_id,
  (SELECT (citation->>'documentId')::uuid FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m.answer->'citations')='array' THEN m.answer->'citations' ELSE '[]'::jsonb END) citation LIMIT 1)
)
INSERT INTO chat_sessions(id,owner_id,document_id,title,revision,created_at,updated_at)
SELECT gen_random_uuid(),u.owner_id,u.document_id,COALESCE(NULLIF(left(u.first_question,64),''),'Previous conversation'),u.revision,u.created_at,u.created_at
FROM unassigned u;
WITH unresolved AS (
 SELECT m.id,m.owner_id,m.created_at,
  (SELECT (citation->>'documentId')::uuid FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m.answer->'citations')='array' THEN m.answer->'citations' ELSE '[]'::jsonb END) citation LIMIT 1) AS document_id
 FROM messages m WHERE m.session_id IS NULL
), ordered AS (
 SELECT *,min(created_at) OVER (PARTITION BY owner_id,document_id) AS first_at FROM unresolved
)
UPDATE messages m SET session_id=s.id
FROM ordered o JOIN chat_sessions s ON s.owner_id=o.owner_id AND s.document_id IS NOT DISTINCT FROM o.document_id AND s.created_at=o.first_at
WHERE m.id=o.id;
ALTER TABLE messages ALTER COLUMN session_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS messages_owner ON messages(owner_id,created_at);
CREATE INDEX IF NOT EXISTS messages_session_recent ON messages(session_id,created_at);
GRANT USAGE ON SCHEMA public TO virallens_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON account_state,documents,versions,chunks,chat_sessions,messages TO virallens_app;
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['account_state','documents','versions','chunks','chat_sessions','messages'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
 IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename=t AND policyname='owner_only') THEN
 EXECUTE format('CREATE POLICY owner_only ON %I TO virallens_app USING (owner_id = nullif(current_setting(''app.owner_id'',true),'''')::uuid) WITH CHECK (owner_id = nullif(current_setting(''app.owner_id'',true),'''')::uuid)',t);
 END IF;
END LOOP; END $$;
