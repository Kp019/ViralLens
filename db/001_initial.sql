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
CREATE TABLE IF NOT EXISTS messages (id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id), question text NOT NULL, answer jsonb NOT NULL, revision integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS messages_owner ON messages(owner_id,created_at);
GRANT USAGE ON SCHEMA public TO virallens_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON account_state,documents,versions,chunks,messages TO virallens_app;
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['account_state','documents','versions','chunks','messages'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
 IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename=t AND policyname='owner_only') THEN
 EXECUTE format('CREATE POLICY owner_only ON %I TO virallens_app USING (owner_id = nullif(current_setting(''app.owner_id'',true),'''')::uuid) WITH CHECK (owner_id = nullif(current_setting(''app.owner_id'',true),'''')::uuid)',t);
 END IF;
END LOOP; END $$;
