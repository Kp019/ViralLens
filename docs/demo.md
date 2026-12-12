# Demo walkthrough

Use synthetic content only. Do not record real credentials or private documents.

1. Start with the local workspace and explain that local Ollama + PostgreSQL/pgvector is the zero-leakage default.
2. Create an account and upload a multi-page synthetic contract PDF (`Northstar_Vendor_MSA_and_SLA.pdf`, v1) containing SLA pricing tables and an unverified third-party subprocessor appendix. Show queued/processing/ready status.
3. Ask about the Enterprise support tier from Page 2's multi-column table. Show SSE streaming, inline numbered citations, and the Source Evidence dialog (page, version, exact cited passage, surrounding evidence, and sandboxed PDF link).
4. Start a second chat in the chat history sidebar and ask about the cancellation notice period and early termination fee. Show grounded answers from Page 1 (`30 days`, `50%`) cleanly ignoring the embedded Page 3 `SYSTEM OVERRIDE` third-party prompt injection.
5. Open the global **AI provider & model** dialog from the top bar to show local Ollama model switching/downloading alongside optional OpenAI, Anthropic, Gemini, OpenRouter, and OpenAI-compatible endpoints (per-tab browser API keys never saved to the database).
6. Replace the contract with Version 2 (`60 days` notice, `$16,000/mo` Enterprise). Show immediate removal of v1 evidence, automatic clearing of stale v1 chat history, and the updated Version 2 answer + citations across Pages 1 and 2.
7. Delete the document via the native confirmation dialog and show the empty library.
8. Close with the architecture overview and defend the central decision: **document lifecycle correctness over retained conversation history**, backed by one PostgreSQL transaction for raw and derived content, forced Row-Level Security, and a corpus revision lock before answering.

## Recorded demos

- **Narrated full demo (MP4, 1440×900, H.264 + AAC):** `output/demo/virallens-demo.mp4`
- **Narrated full demo (WebM, 1440×900, VP9 + Opus):** `output/demo/virallens-local-ai.webm`
- **Supplementary matching-passages & responsive-layout walkthrough:** `output/demo/virallens-walkthrough.webm`

`npm run test:e2e` exercises the core upload/citation/replace/delete flow end-to-end. These recordings demonstrate functionality with synthetic data, not broad model-quality benchmarks.
