# Demo walkthrough

Use synthetic content only. Do not record real credentials or private documents.

1. Start with the local workspace and explain that no cloud model API is used.
2. Create an account and upload a policy PDF. Show queued/processing/ready state.
3. Ask “What is the cancellation notice period?” Show the numbered citation, page, version, exact quote and original PDF link.
4. Replace the policy with a new notice period. Show version 2, cleared history and the new answer; old evidence is unavailable during replacement.
5. Delete the document. Show the empty library and removal of old history.
6. Defend the central decision: lifecycle correctness over retained conversation history, with one database transaction for raw and derived content and a revision check before answering.

`npm run test:e2e` exercises this flow with synthetic 30-day/60-day PDFs. The supplementary `output/demo/virallens-walkthrough.webm` records the matching-passages workflow and responsive layout.

`output/demo/virallens-local-ai.webm` records actual local Ollama answers, source inspection, replacement from 30 to 60 days, deletion and a closing slide defending the lifecycle decision. Recreate it with `node --import tsx scripts/record-demo.ts` while Docker is running and the models are ready. The script asserts both answers and the cleared history; it uses a fresh synthetic account. These recordings demonstrate functionality, not broad model-quality evidence.
