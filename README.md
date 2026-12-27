# Ledgerline Document Intelligence

A local-first document intake and invoice review system. It keeps the existing React/Vite frontend and Express API. Uploads are processed in a serial background queue, parser metadata is stored with the document, and a reviewer can correct extracted fields.

## Run locally

Requirements: Node.js 22.3+ (or Node 20.16+) and npm. Scanned-PDF OCR also requires Poppler's `pdftoppm` binary. On first OCR use, Tesseract.js may need access to download the English traineddata file; the OCR itself runs locally.

```sh
npm install
npm run dev
```

Open the Vite address (normally `http://localhost:5173`). Vite proxies `/api` to Express on port 3000. For a production-style single process:

```sh
npm run build
npm start
```

Then open `http://localhost:3000`.

Copy `.env.example` to `.env` to configure limits or optional OpenAI extraction/search. Without `OPENAI_API_KEY`, only local extraction and keyword search run; no OpenAI request is made. With a key, document text is sent to OpenAI for invoice extraction and embeddings. Use that mode only when your data policy permits external processing.

## Processing behavior

### PDF

The PDF parser extracts digital text in sequential batches (`PDF_TEXT_BATCH_PAGES`) and reports page progress while each batch completes. Pages with at least 35 extracted characters and five letter/number tokens use digital text. Empty or low-text pages alone are rendered by Poppler and sent to English Tesseract OCR. Original page order and page provenance are retained. PDF work is bounded by page, combined text, per-pass timeout, OCR, and total-processing limits. The parser currently reads the source PDF into memory and retains extracted page text for compatibility, so configured limits still matter for large inputs. Rendered page images are temporary and removed in `finally` cleanup.

### Images

JPG/JPEG, PNG, and TIFF file signatures are checked before decoding. Sharp validates dimensions, applies EXIF orientation, limits/resizes the page, converts to grayscale, normalizes contrast, and produces an in-memory OCR copy. The uploaded original is unchanged. TIFF pages are processed one at a time, in order, up to the configured page limit. OCR confidence below 70 is flagged for review; no synthetic confidence is added.

### Spreadsheets

XLSX, XLS, and UTF-8 CSV are parsed in a resource-limited worker. Worksheet names, row numbers, cell values, display values, formulas and types are retained during parsing. The mapper supports horizontal tables and label/value invoice layouts, including separate item and summary sections. Matching summary sheets are merged without creating another invoice. Unmapped sheets can produce a review warning.

Cached numeric formula results are retained. When an amount is unavailable and quantity and unit price are valid, the application calculates their product using currency precision and marks the result in `lineItems[].source.amount` with its method and cell state. The enclosing source retains the sheet and row. Blank cells, uncached formulas, invalid formulas and unsupported formulas are distinguished. Unsupported or invalid values and missing inputs are flagged for review. No arbitrary spreadsheet formulas are executed.

### Invoice shape

`invoice` remains the first invoice object for backward API compatibility. `invoices` is an additive array for spreadsheets with multiple records. Dates normalize to ISO `YYYY-MM-DD` where recognizable; monetary values normalize to decimal strings. Unknown values remain `null` unless a spreadsheet line amount can be derived from valid quantity and price. Model-reported uncertainty is kept as field names and shown as a review issue, without fabricated numeric confidence.

Each normalized invoice includes nullable invoice number/date, supplier/customer, subtotal/tax/total/currency, and `lineItems` containing nullable description, quantity, unitPrice, and amount. Invoice-level source metadata identifies PDF pages or spreadsheet sheet/rows.

## Validation and review

Processed documents have a separate `reviewStatus`: `pending`, `in_review`, `reviewed`, or `needs_attention`. Existing processing `status` values remain available to preserve the upload API behavior. Validation reports missing/invalid fields, negative amounts, line-item math, subtotal-to-lines reconciliation, tax components, invoice totals, and cross-document conflicts with source references. Financial checks do not infer missing values. `discount`, `additionalCharges`, multiple `taxes`, and scoped `otherAdjustments` can be represented and edited; unknown adjustment scope leaves reconciliation incomplete.

Rounding tolerance is configurable with `FINANCIAL_ROUNDING_TOLERANCE` (default `0.02`, bounded to currency precision unless a request supplies an explicit override). Exact duplicate classification requires matching supplier, invoice number, total, and currency, with no conflict in available date, customer, subtotal, or tax. Incomplete evidence is potential; duplicate candidates can come from distinct rows inside the same document. Amount alone is never enough. Cross-document comparisons require a compatible supplier identity with an invoice number, or a unique multi-field fallback when a number is missing; supplier matching only ignores casing and repeated whitespace. Results preserve matched, unmatched, ambiguous, and field-conflict states in `data/comparisons.json`. Manual corrections append field-level history with previous and updated values; line-item source references are retained through edits and cannot be changed through the correction API. Reviewer ID is null because this local demo has no authentication. Marking a document reviewed is blocked by validation errors unless the reviewer records an override reason.

## Limits and configuration

The upload API accepts at most 20 files per request and 20 MB per file. Defaults below are configurable through environment variables:

| Setting | Default | Applies to |
| --- | ---: | --- |
| `MAX_PDF_PAGES` | 100 | Total pages per PDF |
| `PDF_TEXT_BATCH_PAGES` | 25 | Pages extracted per sequential text batch (1–100) |
| `MAX_PDF_TEXT_CHARS` | 10000000 | Maximum combined digital and OCR text characters per PDF |
| `MAX_PDF_PROCESSING_MS` | 600000 | Total PDF processing deadline in milliseconds |
| `MAX_DOCUMENT_OCR_MS` | 300000 ms | Total page OCR time per document |
| `OCR_TIMEOUT_MS` | 120000 ms | OCR worker startup or one page recognition |
| `MAX_IMAGE_PAGES` | 20 | Pages in one TIFF |
| `MAX_IMAGE_PIXELS` | 40000000 | Pixels per image page / rendered PDF page |
| `MAX_SHEET_COUNT` | 50 | Worksheets per workbook |
| `MAX_SHEET_ROWS` | 20000 | Rows per worksheet |
| `MAX_SHEET_COLUMNS` | 100 | Columns per worksheet |
| `SPREADSHEET_TIMEOUT_MS` | 15000 ms | Workbook worker timeout |
| `PDF_TIMEOUT_MS` | 90000 ms | One PDF metadata or text pass |
| `OPENAI_TIMEOUT_MS` | 20000 ms | One OpenAI request |
| `FINANCIAL_ROUNDING_TOLERANCE` | 0.02 | Configured base tolerance; effective tolerance respects currency minor units |

The app has a single-process queue and JSON file store. A generated 1,000-page digital PDF passed the bounded parser test with the page limit explicitly raised; this does not establish throughput for large scanned documents or arbitrary PDFs. These limits are resource safeguards, not an enterprise throughput claim. OCR language baseline is English. Orientation correction uses image EXIF metadata; there is no OCR-based deskew or automatic text-orientation detection.

## API

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/api/health` | API status, queue depth, and LLM configuration |
| POST | `/api/documents` | Upload multipart `files` |
| GET | `/api/documents?q=&status=&reviewStatus=&documentType=&supplierName=&customerName=&invoiceNumber=&page=&limit=&searchMode=` | List, search, filter, and paginate documents; pagination totals and actual search mode are returned in headers |
| GET | `/api/documents/:id` | Read one document, first invoice, all invoices, and extraction metadata |
| PATCH | `/api/documents/:id` | Save a corrected `invoice`; optional `invoiceIndex` selects a multi-invoice record |
| POST | `/api/documents/:id/validate` | Rerun validation with optional required fields and tolerance |
| GET | `/api/documents/:id/validation` | Retrieve validation results and severity summary |
| GET | `/api/documents/:id/history` | Retrieve correction and review-status history |
| PATCH | `/api/documents/:id/review-status` | Update the explicit review status; unresolved errors require an override reason to mark reviewed |
| GET | `/api/duplicates?documentId=` | Retrieve exact and potential duplicate pairs |
| POST | `/api/comparisons/pdf-pdf` | Compare PDF invoice records across left/right document groups |
| POST | `/api/comparisons/pdf-spreadsheet` | Compare PDF invoices with XLSX/XLS/CSV records |
| GET | `/api/comparisons?documentId=` | List persisted comparisons, optionally filtered by document |
| GET | `/api/comparisons/:id` | Retrieve one comparison result |
| POST | `/api/documents/:id/reprocess` | Retry a completed or failed job |
| DELETE | `/api/documents/:id` | Delete metadata and the uploaded file |
| GET | `/api/documents/:id/source` | Open the original uploaded file |

Search uses case-insensitive all-term matching across filenames, invoice identifiers and parties, extracted text, document type, and statuses. `page` defaults to 1 and `limit` to 50 (maximum 100); results have stable upload-time ordering and `X-Total-Count`, `X-Page`, `X-Page-Size`, and `X-Search-Mode` headers. `searchMode=keyword` forces keyword matching. `auto` (default) and `semantic` attempt OpenAI embeddings when configured; real cosine scores and `searchMatch.type` are returned for semantic results. Documents without embeddings use a keyword fallback and are marked as keyword matches. If the provider is unavailable, the endpoint falls back to keyword search and reports that in `X-Search-Mode`.

## Storage and security

The demo persists documents in `data/documents.json`, comparison snapshots in `data/comparisons.json`, and originals in `data/uploads/`. The proposed relational mapping is in [docs/DATABASE-SCHEMA.md](docs/DATABASE-SCHEMA.md). The running app stores JSON snapshots. JSON snapshots use serialized in-process updates and write-to-temp then rename replacement. Queued or processing documents found after restart are marked failed with a retryable explanation unless a completed history event permits recovery. This remains local, single-process persistence without cross-process locking or transactions. Malformed JSON prevents startup and is preserved. Spreadsheet decoding runs with worker heap, row, column, sheet and time limits.

This is a single-user demo. It has no authentication, tenant isolation, malware scanning, encryption at rest, durable distributed queue, rate limiting, or multi-process coordination. Use synthetic or approved data. Add deployment security and a representative accuracy/scale evaluation before company data or production workloads.

## Tests and evaluation

```sh
npm test
npm run build
npm run evaluate
```

`npm test` runs fixture PDFs, images, multipage TIFF, XLSX, XLS, and CSV through the production parser functions, tests the API and browser, and mocks OpenAI responses. `npm run fixtures` regenerates synthetic fixtures. `npm run evaluate` measures synthetic text-field accuracy and parser execution times. Run `node scripts/evaluate-original-invoices.js` for the separate user-labeled spreadsheet API benchmark. Results and limits are in [docs/EVALUATION.md](docs/EVALUATION.md).

The original Playwright walkthrough is available alongside the expanded submission recording. See [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md) for recording instructions and comparison limitations.

## Architecture

```text
Browser (React/Vite)
       |
       v
Express REST API -> serialized in-process queue
       |                   |-> PDF.js text per page -> Poppler render -> Tesseract OCR
       |                   |-> Sharp image checks/preprocessing -> Tesseract OCR
       |                   |-> SheetJS worker -> per-sheet/per-row invoice mapping
       |                   |-> local extraction or bounded OpenAI JSON extraction
       |                   `-> validation, duplicate/cross-document checks, review status, correction history
       `-> JSON document store + original upload files
```

## Assignment evidence

- `docs/ASSIGNMENT-CHECKLIST.md`: milestone acceptance evidence and remaining limits.
- `docs/EVALUATION.md`: synthetic benchmark, separate original spreadsheet results and measurement limits.
- `docs/DATABASE-SCHEMA.md`: proposed relational schema for a future migration.
- `docs/PROMPTS_AND_AI_DISCLOSURE.md`: runtime prompts and AI development disclosure.
- `docs/WALKTHROUGH.md`: recording instructions and comparison limitations. The [expanded walkthrough](artifacts/ledgerline-submission-walkthrough.webm) shows the local workflow.
- `docs/SUBMISSION-FILES.md`: submission inventory.

The synthetic labeled-text benchmark reported 21/21 correct fields. The separate parser run returned successfully for 10/10 fixtures; parser success does not establish extraction accuracy. The original spreadsheet API benchmark reported 32/32 exact scalar fields, 4/4 documents meeting all labeled criteria, and 10/10 XLSX line-amount checks. Run `node scripts/evaluate-original-invoices.js` against the labels in `evaluation/original-invoices.json` to reproduce the spreadsheet benchmark. These small datasets do not establish representative real-world or scanned-document accuracy.
