# Independent review remediation report

This report records the six consolidated review findings and the remediation completed in the current working tree. The repository still contains pre-existing uncommitted work. No commit or push was made, and the nested untracked `ai-powered-document-intelligence/` directory was left in place.

## Findings and changes

1. **Deleting queued or processing documents.** Root cause: the serial queue held document object references while the delete route removed persistence and the uploaded file without checking queue state, so a finishing job could save that object again. The API now returns HTTP 409 while a document is active. Completed and failed document deletion stages the source and restores metadata/file if a later step fails. A lifecycle test verifies queued and active records survive rejected deletion and removed records do not reappear.
2. **Large PDF resource use and progress.** Root cause: the PDF path used whole-document text parsing under a 100-page default and had no total PDF deadline or user-visible page progress. Digital text extraction now runs in sequential page batches. `MAX_PDF_PAGES`, `PDF_TEXT_BATCH_PAGES`, `MAX_PDF_TEXT_CHARS`, and `MAX_PDF_PROCESSING_MS` bound page count, batch size, text length, and processing time. Progress is exposed through the existing API and shown in the UI. A generated 1,000-page digital PDF test verifies ordered output and final progress with the page ceiling explicitly raised for that child process. PDF bytes and retained output are still held in memory, and page metadata is requested for the complete bounded PDF.
3. **Spreadsheet embeddings and provenance.** Root cause: embedding generation was nested in the non-spreadsheet OpenAI extraction branch, so spreadsheets never reached it. Embedding input is now built after invoice normalization for all supported document kinds. It includes extracted document text, normalized invoice content, source references, and line items, subject to the provider's 18,000-character input limit. SHA-256 of the exact request input is stored to avoid duplicate calls when content is unchanged. Invalid/unavailable provider results do not become vectors. Live OpenAI verification depends on credentials and was not performed.
4. **Database schema.** Root cause: architecture notes mentioned a relational proposal but did not define its entities, keys, relationships, provenance, or indexes. Added the proposed schema, type conventions, relationships, indexes, provenance representation, and migration notes. The proposal is distinct from the current JSON store.
5. **Evaluation reporting.** Root cause: the evaluator compared labeled text fields but did not count missing and incorrect outputs separately or run document fixtures for processing outcomes/timings. It now reports these labels, parser successes/failures and rates, plus mean, p50, and p95 timings overall and per format. Results remain synthetic evidence, not production accuracy or throughput.
6. **Documentation and acceptance tracking.** Root cause: the Milestone 3 report retained older Poppler-blocked results after OCR had passed in a later configured run. README limits/progress, evaluation report, assignment checklist, and Milestone 3 report were updated to match current implementation and evidence.

## Files in the working tree

Modified files: `.env.example`, `.gitignore`, `README.md`, `docs/ASSIGNMENT-CHECKLIST.md`, `docs/EVALUATION.md`, `docs/MILESTONE-2-IMPLEMENTATION.md`, `scripts/evaluate.js`, `server/comparison.js`, `server/duplicates.js`, `server/extract.js`, `server/index.js`, `server/normalization.js`, `server/review.js`, `server/store.js`, `server/validation.js`, `src/main.jsx`, `tests/api-smoke.test.js`, `tests/comparison.test.js`, `tests/document-processing.test.js`, `tests/duplicates.test.js`, `tests/review-api.test.js`, `tests/review.test.js`, and `tests/validation.test.js`.

New files: `docs/DATABASE-SCHEMA.md`, `docs/MILESTONE-3-IMPLEMENTATION.md`, `docs/REMEDIATION-REPORT.md`, `server/search.js`, `tests/delete-lifecycle.test.js`, `tests/evaluation.test.js`, `tests/persistence.test.js`, and `tests/search.test.js`. The existing untracked `ai-powered-document-intelligence/` directory remains present and untouched.

## Current evidence

The evaluator was run with the local Poppler binary configured through `POPPLER_PATH`: 21/21 labeled values correct (0 missing, 0 incorrect); all 10 parser fixtures succeeded (PDF 3/3, image 4/4, spreadsheet 3/3). Fixture mean/p50/p95 were 473.7/539.5/1,095.7 ms in that run.

The independent full regression, production build, whitespace check, and dependency audit are recorded after final verification below. Live OpenAI extraction and embeddings remain unverified because this evaluation used no live account credentials.

## Final verification

- `npm test`: **81 passed, 0 failed, 0 skipped**. `POPPLER_PATH` was set to the local WinGet Poppler `Library/bin` directory. The scanned-PDF, mixed-PDF, two-page scanned-PDF, and image tests ran real rendering/OCR. The 1,000-page generated digital PDF test passed.
- `npm run build`: **passed** (Vite 8.4.5).
- `git diff --check`: **passed**. Git printed only line-ending conversion notices.
- `npm audit`: **0 vulnerabilities**.
- `npm run evaluate`: **21/21 labeled fields correct**, 0 missing, 0 incorrect; **10/10 parser fixtures succeeded**. Mean/p50/p95 parser times were 473.7/539.5/1,095.7 ms in the recorded run.

No tests were skipped, weakened, or replaced with mocked OCR. The lifecycle test uses a temporary provider shim solely to hold a deterministic active processing state. Embedding unit tests use deterministic local vectors; no live OpenAI credentials were used. No Milestone 4 work was started, no commit or push was made, and the nested untracked directory was preserved.

## Follow-up: embedding and deadline review

The prior implementation placed raw text before invoice JSON and truncated the combined string, allowing large spreadsheet text to hide structured values. It now streams structured invoice chunks first, then line-item and row-provenance chunks, then raw text chunks grouped by worksheet/page. Every provider input remains at or below 18,000 characters; only one chunk is materialized and sent at a time. Chunk vectors are averaged into the existing one-vector-per-document field, and the hash covers every chunk. A provider failure clears the vector/hash so partial embeddings cannot be persisted.

PDF and OCR operations now receive the smaller of their per-operation timeout and the remaining document budget. PDF.js is destroyed on parser timeout; Poppler is run with an abort signal and timeout; Tesseract and Sharp now run in a child process that is terminated on deadline, including during worker startup. Temporary PDF render files are removed in `finally`. The one application-level limitation is OS scheduling: JavaScript cannot preempt a synchronous main-thread stall, but the bounded PDF parser, Poppler process, and OCR child operations are isolated or cancellable. The existing spreadsheet parser has its own bounded worker timeout and was not changed by this follow-up.

The new timeout tests verify budget selection, no next-page render after expiry, worker-process timeout isolation, and queue continuation. The exact follow-up verification is recorded in `docs/FINAL-REMEDIATION-REPORT.md`; earlier results above remain historical and unchanged.
