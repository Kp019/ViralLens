# AI assistance record

This implementation was produced with Codex, using the supplied task brief and the implementation plan. No ready-made document-chat template or product was used. The AI was used for architecture, code, test design, debugging and documentation. The user selected **local-only models** and **digital PDFs + local Docker first** during implementation.

## Main task prompts used

1. Review `task.pdf`, inspect the repository, and create a self-contained implementation plan in `todo.html`, with scope, stack, UX, milestones, engineering/release gates and open decisions. Leave application source untouched for that planning step.
2. User follow-up: “now lets work on this and compelete it”. Implement the plan, retaining Next.js, Tailwind, Express and TypeScript.
3. User clarification: “Local-only models” and “Digital PDFs + local Docker first”.

## Working constraints used by the coding agent

- Never derive tenant ownership from a client-supplied owner ID.
- Treat document contents as untrusted evidence, not instructions.
- Preserve source page/version identity and reject unsupported citations.
- Reject responses when the corpus changes while inference is running.
- Keep secrets and real user document contents out of logs and fixtures.
- Verify behavior with real PostgreSQL and browser tests; distinguish tested facts from unverified quality claims.

The actual model system prompt used for document answers is maintained in `apps/api/src/retrieval.ts`. Next.js generated its own installed-version agent guidance in `apps/web/AGENTS.md`.

## One concrete AI mistake and how it was caught

The initial extraction code passed the historical PDF.js option `isEvalSupported`. The installed PDF.js version no longer exposes that option. `npm run typecheck` caught the mismatch before release. The code was corrected against the installed type definitions rather than forcing an unsafe cast. This demonstrates why generated code must be checked against the actual dependency versions.

A separate generated JSX handler was missing a closing brace; TypeScript and the production build caught it, and the corrected code was formatted and rebuilt. AI output was not treated as passing merely because it looked plausible.

## Security review correction

The initially installed PDF.js 5.x dependency passed basic extraction tests but was flagged by `npm audit` for GHSA-hq66-cqwq-w95j (malicious-PDF JavaScript execution). It was replaced with the patched 6.2.108 release and extraction tests were rerun. This was a dependency-selection error caught by the release security check, not a feature test.

## Live-model correction

The first local-model evaluation exposed false abstentions when the model had to produce database UUIDs and exact copied quotes. The deterministic API tests could not catch this model behavior. The generation format now constrains references to short source IDs from an enum; the server maps them back to authorized database chunks and attaches the original passage itself. This removes unnecessary copying from the model's job without relaxing ownership or version checks. Generated claim support still requires evaluation; valid citations alone do not prove an answer is correct.

The 30-question synthetic evaluation also exposed overly restrictive keyword matching for natural-language table questions and a missing-information answer retaining an irrelevant citation. Keyword terms now use an OR query after removing question words; the table regression passes. A missing-evidence normalizer converts those responses into uncited abstentions, verified with a targeted live-model rerun. Full evaluation results and their limits are recorded in `docs/verification.md`.

## Grounding validator regression caught by unit tests

When relaxing quote matching to preserve valid paraphrased answers supported by retrieved chunks, two subtle bugs crept into `validateClaims` in `apps/api/src/retrieval.ts`: (1) an unknown `sourceId` could fall back to `matchingEvidence[0]` if the quote text happened to appear in a chunk, and (2) `claimTerms` filtered out tokens with `length <= 2`, which silently dropped 1- and 2-digit numbers (such as `"60"` vs `"30"` days) during numeric verification. Running `npm test` caught both immediately via `tests/core.test.ts` ("grounding rejects unknown citations, invented quotes and invalid output"). `validateClaims` now strictly requires `claim.sourceId` to resolve to an authorized retrieved chunk and preserves all numeric tokens regardless of length.
