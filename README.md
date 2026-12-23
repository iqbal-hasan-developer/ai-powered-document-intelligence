# Ledgerline Document Intelligence

A local-first MVP for invoice document intake and human review. The React interface is served by an Express API. Uploaded files are processed in a background queue, extracted fields are validated, and reviewers can correct values before marking a record reviewed.

## Run locally

Requirements: Node.js 20 or newer and npm.

```sh
npm install
npm run dev
```

Open the Vite address shown in the terminal (normally `http://localhost:5173`). The Vite development server proxies `/api` requests to the Express server on port 3000. For a production-style single-process run:

```sh
npm run build
npm start
```

Then open `http://localhost:3000`.

For AI-backed extraction, copy `.env.example` to `.env`, set `OPENAI_API_KEY`, then run `npm start`. Without a key, deterministic local rules are used. Do not commit `.env` or real customer documents.

## Supported inputs

- Digital text PDFs
- Scanned PDFs using Poppler rendering plus Tesseract OCR (install Poppler and set `POPPLER_PATH` if `pdftoppm` is not on PATH)
- JPG, JPEG, PNG, and TIFF images using Tesseract OCR
- XLS, XLSX, and CSV spreadsheets

Files are limited to 20 MB each and 20 files per upload request. Processing is serial within one application process and is intended for a demo dataset, not a high-volume deployment. OCR quality depends on scan legibility; low-text results are flagged for manual review.

## API

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/api/health` | API status, queue depth, and LLM configuration |
| POST | `/api/documents` | Upload multipart `files` (one or more) |
| GET | `/api/documents?q=&status=` | List/filter/search document metadata, fields, and extracted text |
| GET | `/api/documents/:id` | Read one document record |
| PATCH | `/api/documents/:id` | Save manually corrected `invoice` fields |
| POST | `/api/documents/:id/reprocess` | Queue a failed or completed document again |
| DELETE | `/api/documents/:id` | Delete a record and its uploaded source file |
| GET | `/api/documents/:id/source` | Open the uploaded source file |

## Data model

The MVP persists records in `data/documents.json` and original uploads in `data/uploads/`. A production deployment should move this model to PostgreSQL and store files in object storage. The proposed relational shape is:

```text
documents(id, filename, mime_type, size_bytes, storage_key, status,
          uploaded_at, processed_at, updated_at, raw_text, extraction_method, error)
invoices(document_id, invoice_number, invoice_date, supplier_name, customer_name,
         subtotal, tax, total, currency)
line_items(id, document_id, description, quantity, unit_price, amount)
validation_issues(id, document_id, code, field, severity, message, resolved_at)
document_history(id, document_id, action, created_at, details_json)
```

Search uses OpenAI vector embeddings (`text-embedding-3-small`) and cosine similarity when `OPENAI_API_KEY` is configured. Without a key, it falls back to case-insensitive all-terms keyword matching over filenames, extracted fields, and OCR/text. Text sent to OpenAI for extraction and embeddings leaves the local machine, so configure this only where your data policy allows it. The upload, status, correction, retry, and search routes are suitable boundaries for replacing JSON storage with PostgreSQL and adding Redis-backed workers and pgvector.

## Validation and tests

Checks flag missing key fields, duplicate supplier/invoice-number pairs, subtotal plus tax mismatches, and line-item sum mismatches. Missing values remain `null`; extraction never fills a value solely to make totals balance. All `needs_review` values should be verified against the source.

```sh
npm test
npm run build
npm run evaluate
npm run walkthrough
```

The walkthrough script needs the Playwright Chromium browser once per machine: `npx playwright install chromium`.

The automated tests cover labeled extraction, spreadsheet headers, missing values, numeric and arithmetic checks, duplicates, and cross-document mismatches. The evaluator measures exact-field accuracy and mean extraction time on four synthetic snippets. This is a smoke-test baseline, not a production accuracy estimate; measure field-level precision/recall, job success rate, and processing time on a representative labeled holdout set before making deployment claims.

## Architecture and limits

```text
Browser (React/Vite) -> Express REST API -> in-process job queue
                                    |-> PDF text / Tesseract OCR / XLSX parser
                                    |-> rules extraction or optional OpenAI JSON extraction
                                    |-> validation + review corrections
                                    `-> JSON document store + local upload files
```

This is a single-user demonstration app. It has no authentication, tenant isolation, malware scanning, encryption-at-rest, durable distributed queue, rate limiting, multi-process coordination, or production scale evaluation. Spreadsheet parsing runs in a resource-limited worker with a timeout because the current npm `xlsx` package has published parsing advisories and no patched npm release. Use synthetic or approved data only. Add those controls before handling sensitive business documents in a real company environment.

## Assignment evidence

- `docs/ASSIGNMENT-CHECKLIST.md` maps the seven project tasks to implementation and evidence.
- `docs/EVALUATION.md` records the measured synthetic baseline and its limits.
- `docs/PROMPTS_AND_AI_DISCLOSURE.md` records the extraction prompt and AI assistance disclosure.
- `docs/WALKTHROUGH.md` provides a concise recording outline and current recording status.
