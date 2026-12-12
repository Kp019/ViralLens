# ViralLens

Private document chat with page-level evidence, built from scratch with TypeScript, Next.js, Tailwind CSS, Express, PostgreSQL/pgvector and local Ollama models.

**Document storage and indexing stay on your machine.** Chat defaults to local Ollama open-source models (you can switch between installed models or pull new ones from the chat toolbar). You can also connect **OpenAI (ChatGPT)**, **Anthropic (Claude)**, **Google Gemini**, **OpenRouter**, or any **OpenAI-compatible endpoint** (such as LM Studio, vLLM, llama.cpp, Groq, or DeepSeek) using either a per-tab API key or optional server-side environment variables. Cloud providers receive the question, recent chat context, and retrieved document passages; their API usage may be billed by the provider.

## Run with Docker

Prerequisites: Docker Engine/Desktop with Compose, approximately 8 GB available RAM (16 GB system RAM recommended), 20 GB free disk, and internet for the first image/model download.

```bash
docker compose up --build
```

Open http://localhost:3000 and create an account. The pinned Ollama container is version 0.24.0. The first run downloads `llama3.2:3b` and `nomic-embed-text`; this can take several minutes. Click the global **AI model** selector in the top bar from any screen to configure the provider and model for all document chats: **Local models (Ollama)** (switch installed models or download new open-source models), **OpenAI (ChatGPT)**, **Anthropic (Claude)**, **Google Gemini**, **OpenRouter**, or **OpenAI-compatible** (e.g., LM Studio, vLLM, llama.cpp, Groq, DeepSeek). Provider preferences apply globally across chats and tabs; API keys stay in the browser (cleared on sign-out) and are never stored in chat history or the database, or can be preconfigured via `.env`. Local Ollama continues to handle document embeddings and indexing (with automatic full-text fallback when Ollama embeddings are unavailable).

Only the web application and development database are published, both on loopback. Do not expose this local configuration to the public internet. It deliberately uses a documented local-only database password and HTTP cookies; an HTTPS deployment automatically uses Secure cookies when `APP_ORIGIN` is HTTPS. Docker volumes preserve documents, accounts and models across restarts.

```bash
docker compose logs -f models worker  # model downloads and ingestion events
docker compose stop                  # stop without deleting data
```

Do not run `docker compose down -v` unless you intend to delete all local database and model volumes.

## Local development

Node.js 24+, Docker for PostgreSQL, and a local Ollama installation are required.

```bash
npm ci
docker compose up -d db
cp .env.example .env
ollama pull llama3.2:3b
ollama pull nomic-embed-text
npm run db:migrate
npm run dev
```

The web app listens at port 3000, API at 4000, and local Ollama at 11434. Use `localhost:3000`, not another hostname, because mutating requests enforce `APP_ORIGIN`. The Next.js rewrite keeps the browser on one origin. `AI_MODE=extractive` disables embeddings/generation for deterministic tests; it is not represented as generative RAG.

Environment variables are documented in `.env.example`: `DATABASE_URL`, `APP_ORIGIN`, `PORT`, `AI_MODE`, `OLLAMA_URL`, `AI_MODEL`, `EMBEDDING_MODEL`, plus optional provider credentials `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `CUSTOM_LLM_URL`, and `CUSTOM_LLM_API_KEY`. `OLLAMA_URL` only permits loopback or the Docker service name `ollama`. Changing the embedding model requires a 768-dimensional compatible model and reindexing every document; changing its dimensions also requires a schema migration.

## Core workflow

1. Sign up using email and a password of at least 12 characters. Sign in/out with persistent, revocable sessions.
2. Upload a digital PDF (20 MB, 200 pages; 20 documents per account). Wait for queued/processing/ready status. Failed or partially readable files explain what happened.
3. Open a ready document to chat, manage multiple chat sessions in the sidebar, and switch providers/models globally from the top bar. Local Ollama runs by default; matching-passages mode returns verbatim excerpts.
4. Inspect inline numbered citation badges (`[1]`, `[2]`) or expand **Sources**: file, version, page, exact quoted passage, surrounding evidence, and a sandboxed authorized link to the original PDF.
5. Replace a file explicitly. Old evidence becomes unavailable immediately. A failed replacement does **not** silently restore an old version; upload a corrected replacement instead.
6. Delete a file. Its PDF bytes, versions, chunks, embeddings and all of the account's stored conversation history are deleted transactionally. The UI invalidates open sources/history when the corpus revision changes.

Replacing, deleting, reindexing or publishing an ingested document clears stored conversation sessions. This intentionally conservative choice avoids retaining stale or derived content across corpus changes; selective cross-version history preservation is deferred until dependency tracking is built.

## Architecture and files

- `apps/web/app/`: responsive Next.js/Tailwind interface; plain-text rendering of answers prevents model-supplied HTML execution. Native dialogs provide focus management.
- `apps/api/src/app.ts`: Express routes, cookie sessions, origin checks, quotas, validation and authorization.
- `apps/api/src/db.ts`: transaction-scoped tenant context and restricted PostgreSQL role.
- `apps/api/src/retrieval.ts`: current-version retrieval, local generation, quotation/citation validation and abstention.
- `apps/api/src/ai.ts`: typed local Ollama adapter, timeouts and readiness checks.
- `apps/worker/src/`: durable version jobs, isolated parsing subprocess, chunking, embeddings and transactional publication.
- `packages/contracts/`: shared Zod schemas and response types.
- `db/001_initial.sql`: schema, pgvector, full-text index and row-level security policies.
- `tests/`: unit, database lifecycle/security and browser/accessibility tests.
- `todo.html`: the original implementation plan, with an implementation status note.

The browser never queries the database or Ollama directly. Auth derives ownership from the session. Every tenant operation switches to a non-owner role with RLS and a transaction-local owner ID; workers use explicit owner/document/version checks. `account_state.revision` serializes lifecycle changes and rejects answers generated against outdated evidence. The final revision check and response occur while holding the account read lock.

Raw PDFs are stored as PostgreSQL `bytea`, rather than a separate filesystem/object store. For this bounded local release, keeping raw and derived data in one transaction substantially simplifies deletion and replacement correctness. This is a documented change from the proposal, not an object-storage scaling solution.

Retrieval combines PostgreSQL full-text ranking with exact cosine search over 768-dimensional local embeddings. The current scoring is a simple weighted combination, not calibrated confidence or reciprocal-rank fusion. Retrieved chunks never cross page boundaries and preserve baseline-sorted table row geometry. Original page numbers remain attached. The model chooses schema-constrained short source IDs (`S1..Sn`); the server streams response text over SSE while validating final structure, authorized source IDs, numeric terms, and verbatim quotes before persisting and attaching original passages. Generation has no tools or network access. This cannot prove semantic correctness: inspect important claims against the source.

## Decisions, trade-offs, and what I chose not to build

- **The one decision I'd defend hardest — document lifecycle correctness over retained conversation history:** Replacing or deleting a document removes old versions and clears stored chat history in a single PostgreSQL transaction, while `account_state.revision` locks mutations (`FOR UPDATE`) and re-checks before publishing any answer (`FOR SHARE`), aborting stale in-flight LLM responses if the corpus changed mid-generation. It sacrifices cross-version chat continuity, but directly guarantees users' core promises: no answers from obsolete versions and atomic removal on delete.
- **Raw PDFs in PostgreSQL `bytea` + `FORCE ROW LEVEL SECURITY`:** Keeping raw PDF bytes, versions, chunks, `pgvector` embeddings, and chat sessions in one database transaction eliminates distributed orphan-cleanup bugs between S3, a vector DB, and Postgres. Tenant isolation is enforced by PostgreSQL (`virallens_app` role + transaction-local `app.owner_id`), not just application `WHERE` clauses. Trade-off: bounded local storage scale (large multi-tenant deployments would move blobs to object storage with a transactional outbox and deletion tombstones).
- **Local-first Ollama default with optional global multi-provider switching:** Document storage and embeddings always stay local. Users can switch or pull Ollama models from the top bar, or opt into OpenAI, Anthropic, Gemini, OpenRouter, or any OpenAI-compatible server using per-tab browser keys (cleared on sign-out, never saved to the database) or optional `.env` variables.
- **What I chose not to build in v1 (and why):**
  - *OCR for scanned/image-only PDFs:* Adds heavy native dependencies and uncertain layout accuracy; unreadable pages are explicitly excluded and reported instead of silently misread.
  - *Public SaaS auth & multi-org sharing:* Email verification, password recovery, account deletion, RBAC, and hardened OS sandboxes belong in a hosted-SaaS milestone, not a bounded local first release.
  - *Cross-version chat history preservation:* Safely keeping old chats alongside new document versions requires fine-grained claim-to-chunk dependency tracking; clearing history prevents stale claims from masquerading as current truth.
  - *Approximate vector indexes (HNSW/IVFFlat) & multi-worker queues:* Exact cosine search avoids recall surprises at local scale; scaling out requires proper operational architecture rather than premature complexity.

## AI setup and mistakes caught

See [`docs/ai-usage.md`](docs/ai-usage.md) for the exact prompts, agent constraints, framework guidance ([`apps/web/AGENTS.md`](apps/web/AGENTS.md)), and concrete AI mistakes caught during development (including a PDF.js API mismatch caught by `tsc`, a vulnerable PDF.js 5.x version caught by `npm audit`, live-model UUID citation false abstentions, and a grounding regression where 2-digit numbers were dropped by `claimTerms` and caught by unit tests).

## Quality checks

```bash
npm run typecheck
npm run lint
npm test
npm run test:integration   # creates an isolated *_test database; uses synthetic accounts/files
npm run build
npm run test:e2e           # app/worker running; local Chrome at /usr/bin/google-chrome
```

Set `CHROME_PATH` for another Chrome installation. Browser tests cover signup, upload, source dialog, keyboard dismissal/focus restoration, replacement, deletion, logout, narrow layout and automated WCAG checks. Integration tests cover RLS with missing tenant context, cross-user IDs, source access, current versions, corpus-change races, deletion and malformed files. Unit tests cover bounded page chunking, table geometry, source validation, extraction failure and input limits.

Integration tests automatically create/migrate a separate database whose name ends in `_test` (override with `TEST_DATABASE_URL`). The database account needs CREATE DATABASE permission. Tests only clean their own generated records. Browser tests use synthetic PDFs and delete their uploaded file; their test account can remain in the local database.

## Deliberate limits and biggest risks

- **Digital PDFs only, English first.** OCR, image-only scans and encrypted PDFs are not supported. Pages without enough text are excluded and visibly listed. Basic table rows preserve geometry, but complex multi-column layouts, merged cells and multi-page table headers can still be misread. The source preview explicitly asks users to verify numeric comparisons.
- **No accuracy guarantee.** A valid quote can still fail to support a generated claim. Citation validation catches invented sources/quotes, not all reasoning errors. Prompt injection defenses are layered but not a proof of immunity.
- **Local release, not public SaaS.** No email verification, password recovery, account deletion, organizational sharing, operator dashboard or production-grade abuse prevention is included. A parser subprocess has a memory/time/output bound and no secrets in its environment, but is not a hardened OS/network sandbox. Do not process hostile PDFs in a privileged host environment.
- **Deletion is application-level.** Database rows become inaccessible immediately; old in-flight answers are rejected. PostgreSQL MVCC, WAL, host snapshots and manually created backups may retain physical bytes until their own retention/cleanup. This is not secure disk erasure. In default local Ollama mode, no external model-provider copies are created; opting into a cloud provider via the global AI switcher sends the question, recent context, and retrieved passages to that provider.
- **CPU performance depends on hardware.** Generating can take a minute or more on CPU. Timeouts, per-account concurrency, bounded retries and explicit failure messages prevent unbounded requests; this is not a throughput-optimized service.
- **No hidden fallback generation.** If Ollama fails, local AI mode reports an error. Users can explicitly choose matching passages. Embedding failures publish keyword-searchable content with an indexing warning rather than silently claiming semantic search.
- **Small local scale.** PDF bytes in the database, exact vector search, in-memory API rate limits and a single worker are intentional initial choices. Scaling requires operational design, not just more replicas.

See `docs/decisions.md`, `docs/ai-usage.md`, and `docs/demo.md` for decision rationale, AI assistance and the demo walkthrough. Actual verification results are recorded in `docs/verification.md`; unperformed quality gates remain identified there.

Watch the narrated [full product demo (WebM)](output/demo/virallens-local-ai.webm), plus the supplementary [matching-passages and responsive-layout walkthrough](output/demo/virallens-walkthrough.webm). Reproduction steps are in [docs/demo.md](docs/demo.md); verification evidence is in [docs/verification.md](docs/verification.md).
