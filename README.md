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

The PDF parser reads text page by page. Pages with at least 35 extracted characters and five letter/number tokens use digital text. Empty or low-text pages alone are rendered by Poppler and sent to English Tesseract OCR. Original page order is retained, each page reports `digital`, `ocr`, mixed, or error source metadata, and OCR confidence is retained when Tesseract reports it. Rendered page images are temporary and removed in `finally` cleanup.

### Images

JPG/JPEG, PNG, and TIFF file signatures are checked before decoding. Sharp validates dimensions, applies EXIF orientation, limits/resizes the page, converts to grayscale, normalizes contrast, and produces an in-memory OCR copy. The uploaded original is unchanged. TIFF pages are processed one at a time, in order, up to the configured page limit. OCR confidence below 70 is flagged for review; no synthetic confidence is added.

### Spreadsheets

XLSX, XLS, and CSV are parsed in a resource-limited worker. Each worksheet remains a separate ordered record with its name, row numbers, raw cell value, formatted display value, formula text, cell type, and number format. Cached formula results are read; formulas are not recalculated. The header mapper scans the sheet for invoice/item column names and extracts all nonempty data rows. Rows for the same invoice are grouped and their item rows retained. A sheet with no recognizable header is reported as a validation warning.

### Invoice shape

`invoice` remains the first invoice object for backward API compatibility. `invoices` is an additive array for spreadsheets with multiple records. Dates normalize to ISO `YYYY-MM-DD` where recognizable; monetary values normalize to decimal strings. Unknown fields and missing line-item quantity, price, or amount remain `null`. Model-reported uncertainty is kept as field names and shown as a review issue, without fabricated numeric confidence.

Each normalized invoice includes nullable invoice number/date, supplier/customer, subtotal/tax/total/currency, and `lineItems` containing nullable description, quantity, unitPrice, and amount. Invoice-level source metadata identifies PDF pages or spreadsheet sheet/rows.

## Limits and configuration

The upload API accepts at most 20 files per request and 20 MB per file. Defaults below are configurable through environment variables:

| Setting | Default | Applies to |
| --- | ---: | --- |
| `MAX_PDF_PAGES` | 100 | Total pages per PDF |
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

The app has a single-process queue and JSON file store. These limits are resource safeguards; no thousand-page workload or enterprise throughput claim is made. OCR language baseline is English. Orientation correction uses image EXIF metadata; there is no OCR-based deskew or automatic text-orientation detection.

## API

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/api/health` | API status, queue depth, and LLM configuration |
| POST | `/api/documents` | Upload multipart `files` |
| GET | `/api/documents?q=&status=` | List, filter, or search documents |
| GET | `/api/documents/:id` | Read one document, first invoice, all invoices, and extraction metadata |
| PATCH | `/api/documents/:id` | Save a corrected `invoice`; optional `invoiceIndex` selects a multi-invoice record |
| POST | `/api/documents/:id/reprocess` | Retry a completed or failed job |
| DELETE | `/api/documents/:id` | Delete metadata and the uploaded file |
| GET | `/api/documents/:id/source` | Open the original uploaded file |

Search uses OpenAI vector embeddings and cosine similarity when a key is set. Otherwise, case-insensitive all-term matching searches filename, fields, and extracted text.

## Storage and security

The demo persists documents in `data/documents.json` and originals in `data/uploads/`. Spreadsheet decoding runs with 128 MB worker heap limits, row/column/sheet limits, and a timeout. The direct `xlsx` dependency is pinned to the upstream SheetJS 0.20.3 tarball because the public npm registry package is stale. `npm audit` reports no current vulnerabilities after this migration. The parser remains isolated because office files are untrusted input.

This is a single-user demo. It has no authentication, tenant isolation, malware scanning, encryption at rest, durable distributed queue, rate limiting, or multi-process coordination. Use synthetic or approved data. Add deployment security and a representative accuracy/scale evaluation before company data or production workloads.

## Tests and evaluation

```sh
npm test
npm run build
npm run evaluate
```

`npm test` runs real fixture PDFs, images, multipage TIFF, XLSX, XLS, and CSV through the production parser functions; it also tests the API in a child process and mocks OpenAI responses. `npm run fixtures` regenerates the synthetic fixtures. `npm run evaluate` measures labeled text-field exact match and parser time by representative fixture type; results are synthetic, not a production score.

The Playwright walkthrough can be regenerated after `npx playwright install chromium` using `npm run walkthrough`.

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
       |                   `-> validation, confidence/uncertainty flags, human correction
       `-> JSON document store + original upload files
```

## Assignment evidence

- `docs/MILESTONE-1-AUDIT.md`: initial audit plus completed implementation notes.
- `docs/ASSIGNMENT-CHECKLIST.md`: milestone acceptance evidence and remaining limits.
- `docs/EVALUATION.md`: measured synthetic evaluator and fixture processing timings.
- `docs/PROMPTS_AND_AI_DISCLOSURE.md`: prompt and AI development disclosure.
- `docs/WALKTHROUGH.md` and `artifacts/document-intelligence-walkthrough.webm`: synthetic walkthrough.
