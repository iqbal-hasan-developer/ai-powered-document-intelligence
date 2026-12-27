# Final remediation report: spreadsheet embeddings and processing deadlines

This follow-up addresses only the two findings in the final independent source review. It preserves the React/Vite + Express application, JSON persistence, and one-vector-per-document search contract.

## Finding 1: spreadsheet embedding truncation

**Root cause:** The earlier embedding input put the complete raw document text before structured invoice fields and then truncated the combined string to 18,000 characters. Large spreadsheet text could therefore remove invoice totals, line items, and source coordinates from the provider input.

**Change:** `embeddingChunksForDocument` yields bounded chunks in priority order: document identity, normalized invoice fields, invoice row references, individual line items, then raw text. Raw spreadsheet chunks are grouped by sheet and carry row labels; PDF/image raw chunks carry page context where available. A single invoice/line-item record is never dropped to make room for raw text. Long descriptions are divided into labeled parts; an oversized structured field that cannot be represented within the provider limit fails safely rather than being silently truncated. Raw text is read line by line from the existing string and chunks are sent sequentially, avoiding an additional full-document chunk array.

The schema remains unchanged. Chunk vectors are averaged online into the existing document embedding vector, and a streaming SHA-256 hash covers all chunks. Identical content avoids repeat provider calls. If any provider call fails or returns an invalid/inconsistent vector, the document vector and hash are cleared so a partial result cannot be saved. Keyword search remains available for documents with no vector.

## Finding 2: PDF/OCR deadlines

**Root cause:** The earlier code checked document deadlines between operations but started parser, Poppler, Tesseract, and Sharp work using only their separate timeouts. One operation could therefore continue beyond the remaining document budget.

**Change:** A monotonic document deadline starts at PDF/image processing entry. Each bounded operation uses the smaller of its operation timeout and remaining document budget. PDF source reads receive an abort signal; PDF.js parsing is destroyed on timeout; Poppler receives both a timeout and abort signal. Tesseract initialization, OCR recognition, and Sharp preprocessing now run in a dedicated child process; the parent terminates that process when its operation or document budget expires. This also makes a late OCR result unable to update a failed document. Temporary Poppler output and OCR processes are cleaned up in `finally` paths. Timeout errors are sanitized by the existing API failure handling, and the queue test confirms the next job runs after an OCR timeout.

The PDF parser exposes asynchronous destruction and is destroyed on deadline. Poppler and OCR/Sharp work run in child processes that are terminated on timeout. JavaScript cannot preempt a synchronous stall on the main event loop; the expensive PDF and OCR work covered here is in the parser worker, Poppler child, or OCR child. PDF input and returned page text remain in memory under their existing page/text caps.

## Regression tests

- `tests/search.test.js`: >18,000-character raw spreadsheet input; structured invoice and financial fields retained; line items and sheet/row provenance retained; bounded chunk size; multi-sheet chunks; identical content avoids duplicate provider calls; later provider failure clears partial vectors; existing provider and keyword/semantic search cases remain.
- `tests/document-processing.test.js`: remaining budget selection, operation timeout selection, expired deadline preventing the next page render, timeout cancellation, scanned/mixed/multi-page OCR, image OCR, temporary render cleanup, and generated 1,000-page digital PDF.
- `tests/deadline-queue.test.js`: OCR worker startup timeout marks its document failed and the following CSV job completes.

## Verification

`POPPLER_PATH` was set to the local WinGet Poppler `Library/bin` folder, and `pdftoppm.exe` was verified there.

- `npm test`: **86 passed, 0 failed, 0 skipped**. Real scanned-PDF, mixed-PDF, two-page scanned-PDF, JPG, PNG, and TIFF OCR tests passed. The generated 1,000-page digital PDF test passed with its explicit test limit.
- `npm run build`: **passed** (Vite 8.4.5).
- `git diff --check`: **passed**; Git printed only line-ending conversion notices.
- `npm audit`: **0 vulnerabilities**.
- `npm run evaluate`: **21/21 labeled fields correct**, 0 missing, 0 incorrect; **10/10 parser fixtures succeeded** (3 PDFs, 4 images, 3 spreadsheets). Mean/p50/p95 parser times were **589.6 / 709.0 / 1,357.8 ms** in this run; labeled-snippet mean extraction time was **0.663 ms**. The measurements are synthetic and machine/cache dependent.

The prior six-finding remediation report records its own earlier verification separately. These results are from this final follow-up run. No live OpenAI credentials were used; provider embeddings remain unverified against a live account.

## Files changed in this follow-up

- `server/search.js`
- `server/extract.js`
- `server/deadline.js` (new)
- `server/ocr-worker.js` (new)
- `tests/search.test.js`
- `tests/document-processing.test.js`
- `tests/deadline-queue.test.js` (new)
- `docs/REMEDIATION-REPORT.md`
- `docs/MILESTONE-3-IMPLEMENTATION.md`
- `docs/EVALUATION.md`
- `docs/FINAL-REMEDIATION-REPORT.md` (new)

No dependency was added. No commit or push was made. Milestone 4 was not started.
