# Verification record

Verified on 10 December 2026 on Linux and re-verified on 12 December 2026 on macOS (Node.js 22/24, local PostgreSQL 17/pgvector in Docker, local Ollama `llama3.2:3b` + `nomic-embed-text`). Only synthetic PDFs/accounts were used.

## Passed

- TypeScript strict type checks for API, worker, contracts, scripts/tests and Next.js (`tsc --noEmit`).
- ESLint checks across `apps`, `packages`, `scripts`, and `tests`.
- Next.js 16.5.1 production build.
- 21 unit tests (`tests/core.test.ts` + `tests/providers.test.ts`): citation validation (including unknown-`sourceId` and 1-/2-digit numeric verification), exact quote provenance, page-bounded chunking, digital-table extraction, malformed/empty PDFs, partial extraction, page limits, input validation, missing-evidence abstention, multi-provider URL/SSRF validation, streaming SSE parsers, and schema sanitization.
- Seven real-database integration tests: full lifecycle; malformed-file failure; missing-context RLS; deletion during answer generation; deletion during worker parsing; logout during generation; natural-language table retrieval. The full lifecycle includes two-user authorization probes, old citation rejection, version replacement, raw/derived deletion and session revocation.
- Browser workflow at 1280 px and 390 px: signup → PDF upload → matching passages → citation dialog → Escape/focus restoration → replace → updated evidence → delete → sign out.
- Automated WCAG A/AA scans on authentication, empty library, source dialog, desktop/mobile chat and delete confirmation. Findings were corrected; the final workflow scan passed.
- Production dependency audit: zero known vulnerabilities after upgrading PDF.js to 6.2.108.

## Local Docker and model verification

The final application source built successfully in Docker. Database, migration, API, worker, web and local Ollama services started successfully; model initialization exited successfully. The browser workflow also passed against the Docker deployment.

The complete 30-question synthetic evaluation with `llama3.2:3b` passed 29/30: all 25 supported factual questions and four of five missing-information questions. Median response time was approximately 8.0 seconds; maximum was 13.8 seconds on this host, without concurrent load. The remaining answer correctly stated that the information was absent but incorrectly retained a citation and an answered classification. After correcting that normalization, the targeted live-model regression passed with an explicit abstention and no citations. The full 30-question suite was not rerun after this final classifier change.

Evidence: `output/evaluation/results.json`, `output/evaluation/targeted-regression.json`. The earlier 27/30 run is retained as `output/evaluation/before-retrieval-fix.json`. Expected-term checks are a smoke test, not proof that every generated claim is semantically entailed. The keyword regression, unit suite, strict types and lint passed after the relevant fixes.

The recorded live-model demo is described in `docs/demo.md`.

## Gates not established by these checks

The synthetic evaluation and automated browser checks are not a substitute for three-person usability research, screen-reader testing across assistive technologies, a broad unseen real-world PDF benchmark, a five-concurrent-user load test, or a hardened parser sandbox audit. The proposal's numeric quality and latency thresholds are not claimed as achieved without corresponding evidence.

Public deployment, OCR, password recovery, operational restore/deletion-ledger behavior and scale optimization remain follow-up work outside the user-confirmed local digital-PDF release. There is no production backup/restore system in this release.
