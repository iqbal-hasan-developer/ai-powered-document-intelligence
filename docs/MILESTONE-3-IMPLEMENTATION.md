# Milestone 3 — API, Search, and System Integration

## 1. Audit and implementation plan

The existing React/Vite and Express application already had multi-file upload, parser limits, asynchronous document processing, invoice/page/sheet/row provenance, validation, review corrections and history, duplicate detection, PDF comparisons, retry, JSON persistence, optional OpenAI embeddings, and keyword fallback. Milestone 1 and Milestone 2 implementation evidence remains in their existing documents; this work does not represent independent acceptance of either milestone.

The audit found incomplete API pagination and field filters, no explicit distinction between keyword and semantic results, embeddings missing for some document types, incomplete processing-state history/restart recovery, and direct JSON overwrites vulnerable to interruption. The dashboard did not expose pagination or search mode. The implementation retained the existing routes and response-array contract and addressed those integration gaps in place.

## 2. API changes

- `GET /api/documents` now validates `page`, `limit` (1–100), `status`, `reviewStatus`, `documentType`, and `searchMode`. It filters partial supplier, customer, and invoice-number values and still accepts the existing `q` search.
- Pagination remains an array response for existing clients. `X-Total-Count`, `X-Page`, `X-Page-Size`, and `X-Search-Mode` describe each result page. Default order is stable by upload timestamp and ID.
- Search terms cover filename, all invoice records and fields, extracted text, document type, processing state, and review state.
- Semantic results include `searchMatch.type: semantic` and a cosine similarity score computed from actual stored embeddings. Documents without valid, dimension-compatible vectors can match through keyword fallback and are identified as keyword matches. Provider failure, malformed vectors, or absent credentials falls back to keyword search; the response header reports the mode used.
- Documents retain the legacy `status` field and now also expose `processingStatus` with `queued`, `processing`, `completed`, or `failed`. The history endpoint includes processing transitions.
- Existing upload, detail, validation, correction, review, duplicate, comparison, source, and retry endpoints remain in place. Retry writes queued state before queueing the job and rejects an already active document.

## 3. Persistence and background processing

Document and comparison snapshots are written to unique temporary files and atomically renamed into place. Updates remain serialized inside the Node process, including after a failed write. A restart converts persisted queued/processing documents to failed with an explanatory message and processing-history event, so users can retry them.

The in-process queue continues to process documents serially. Parser and provider errors are isolated to individual jobs; a persistence error is also caught at the queue boundary so later jobs can proceed. This avoids Redis or a database migration for the current local demo. It does not provide cross-process locking, distributed delivery, or high-throughput parallel workers. A malformed JSON file is preserved and startup stops with an error instead of silently replacing data; restore or repair the file before restarting.

## 4. Frontend integration

The existing dashboard now sends pagination and search-mode parameters, exposes Auto/Keyword/Semantic choices, and provides previous/next controls. The existing upload, status polling, failure message, extracted invoice, validation, correction, review, duplicate, comparison, and reprocess flows remain connected to their existing API routes. The document panel shows processing transition timestamps.

## 5. Security and reliability

The existing upload count/size and supported-extension checks, random storage names, UUID route validation, bounded JSON request body, spreadsheet worker limits, and generic processing failure message remain active. This milestone adds validation for search and pagination parameters and avoids returning private file paths or embedding arrays. Unsupported uploads are rejected by the upload middleware. No production security claim is made: the local demo still has no authentication, authorization, tenant boundaries, malware scanning, encryption at rest, or rate limiting.

## 6. Tests and verification

Coverage checks document processing status/history, filtering and pagination, invalid search parameters, deterministic semantic ranking and cosine scores, invalid provider vectors and HTTP failures, missing-vector keyword fallback, failed-job retry, and concurrent JSON updates surviving a separate-process reload. A real two-page scanned-PDF test verifies ordered page provenance and actual OCR text after Poppler renders both pages. Follow-up review remediation also adds active-document deletion protection, large-PDF batching/progress, spreadsheet embedding provenance/hash coverage, and evaluation metric coverage.

**Previously verified Windows run:** 76 passed, 0 failed with Poppler configured. Single-page scanned-PDF OCR, mixed digital/scanned PDF, two-page scanned-PDF OCR, and JPG/PNG/TIFF OCR passed. Build and `git diff --check` passed; `npm audit` reported 0 vulnerabilities. An earlier 73/3 run without configured Poppler is historical and not the accepted result.

**Current remediation run:** 81 passed, 0 failed with Poppler configured, including the new 1,000-page digital-PDF, deletion lifecycle, spreadsheet embedding, and evaluator tests. Build passed, `git diff --check` passed, and `npm audit` reported 0 vulnerabilities. Full command evidence and measured evaluation results are in `docs/REMEDIATION-REPORT.md` and `docs/EVALUATION.md`.

**Final embedding/deadline follow-up:** 86 passed, 0 failed with Poppler configured. New large-spreadsheet chunk and deadline tests passed; real OCR and the 1,000-page digital PDF regression remained passing. See `docs/FINAL-REMEDIATION-REPORT.md` for command results and final evaluation timings.

## 7. Known limitations

- Queue execution is serial and in memory. A process crash loses queued work in memory; persisted active records are recovered as failed for manual retry.
- JSON update serialization is process-local. Multiple server processes pointed at one `DATA_DIR` can still race.
- Semantic retrieval only ranks documents that have embeddings. Documents without embeddings use keyword fallback. Embedding generation now covers spreadsheets as well as other document kinds when configured; real provider calls were not exercised without configured credentials.
- Embedding chunks now prioritize invoice fields, line items, and worksheet/row provenance before raw text. Chunk vectors are aggregated into the existing document vector. Very large spreadsheets can require many sequential provider requests; provider limits or failures leave the vector absent and keyword search available.
- PDF parsing, Poppler rendering, and Tesseract/Sharp OCR use the smaller operation or remaining document deadline. PDF parser destruction, child-process abort, and OCR child-process termination are used for cancellation. A synchronous main-thread stall cannot be preempted by JavaScript; the expensive external/native operations in the PDF/OCR path run in cancellable workers or child processes.
- OpenAI extraction and embedding behavior depends on credentials/network and external data policy.
- Scanned PDF OCR requires Poppler. Configure `POPPLER_PATH` with the directory containing `pdftoppm.exe` or add that directory to PATH for the process running the API/tests.
- The application is a local demo and has no authentication, multi-user safety, or production workload evidence.

## 8. Remaining assignment requirements

The consolidated review report records the current full test run with Poppler configured. Deterministic semantic ranking, spreadsheet embedding input, provider failure handling, and keyword fallback have local tests. Live OpenAI calls remain unverified because real credentials were not used. No Milestone 4 work was started, and no changes were committed or pushed.
