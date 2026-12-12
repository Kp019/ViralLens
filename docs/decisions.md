# Implementation decisions

## Confirmed by the user

- Use local-only models. No documents, prompts or embeddings go to a cloud provider.
- Ship digital PDFs and a local Docker setup first. OCR and public deployment are deferred.
- Implement the project after delivering `todo.html`; the earlier instruction not to edit application code applied to the planning deliverable.

## The decision to defend hardest

**Document lifecycle correctness takes precedence over conversational continuity.** Replacement immediately removes old versions, and any corpus change invalidates conversation history. A monotonically increasing per-account revision prevents responses generated from obsolete evidence from being published. Keeping PDFs and derived evidence in one PostgreSQL transaction makes deletion testable without coordinating an external object store and queue.

This sacrifices retained chat history and increases database storage, but it directly addresses users' explicit concerns about privacy, old versions and deletion. Future selective history retention must track every derived dependency before relaxing this policy.

## Differences from the proposal

- npm workspaces instead of pnpm: the supplied runtime already has npm; a committed lockfile pins the actual dependency graph.
- Parameterized `pg` SQL and a versioned migration instead of Drizzle: explicit SQL makes role switching, RLS and locking visible, with fewer dependencies. The single initial migration is idempotent; future releases must use ordered migrations rather than editing deployed schema history.
- Raw PDFs in `bytea` instead of filesystem blobs: bounded local volume and atomic deletion justify the trade-off.
- Local Ollama is the default zero-leakage provider (pinned Ollama 0.24.0 image by digest, `llama3.2:3b` and `nomic-embed-text`). Users can also switch globally to OpenAI, Anthropic, Google Gemini, OpenRouter, or any OpenAI-compatible server via the top-bar AI settings dialog; browser-entered keys remain in tab session storage (cleared on sign-out) and are never written to PostgreSQL. Document storage and embeddings always stay local.
- Weighted lexical/cosine scores instead of reciprocal-rank fusion: a small baseline, not a calibrated confidence score. Exact search avoids approximate index recall surprises for a small corpus.
- Replacement removes the old version immediately; there is no “cancel replacement and restore old version.” A failed replacement must be retried or replaced. This avoids silently answering from known-obsolete content.
- Native HTML dialogs instead of a component library. Browser tests verify Escape and focus restoration.
- Streaming SSE delivery with server-side validation: response text streams incrementally over `text/event-stream` for responsiveness, while final structured JSON, authorized chunk IDs, numeric terms, and verbatim quotes are validated under a corpus revision read lock before committing and attaching clickable citations.

## Operational boundaries

The Docker configuration is intended for one developer/reviewer machine. Database credentials are local-only defaults; services are not intended for public exposure. The database and models use persistent volumes. No automatic backups are created. If backups are introduced, the operator must define retention and replay deletion records before restoration; the current implementation deletes records rather than maintaining a durable restore-time tombstone ledger.

## References consulted

- Next.js installed documentation: server/client components, rewrites, proxy body limits.
- https://github.com/pgvector/pgvector — exact search and embedding storage.
- https://www.postgresql.org/docs/current/ddl-rowsecurity.html — role/policy behavior.
- https://github.com/mozilla/pdf.js — PDF text extraction and page geometry.
- https://github.com/ollama/ollama/blob/main/docs/api.md — local embedding/chat and structured output.
