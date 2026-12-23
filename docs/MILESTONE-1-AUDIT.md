# Milestone 1 document processing audit

Audit performed against the checked-in repository before implementation changes.

## Existing implementation

- `server/index.js` accepts up to 20 uploads per request and 20 MB per file. It dispatches one file at a time through an in-process queue and stores JSON metadata plus upload paths.
- `server/extract.js` detects types from the filename extension. Digital PDFs are passed to `pdf-parse`; if any text is present, the whole PDF returns that text. If no text exists anywhere, Poppler renders every page in turn for Tesseract OCR.
- Image OCR uses Tesseract.js English directly on the supplied path. There is no signature, dimension, multipage TIFF, preprocessing, orientation, or confidence policy.
- Spreadsheet reads run in a worker thread with a heap limit and 15-second timeout. Each workbook is flattened to text and worksheet rows are flattened into a single array. Names, row numbers, sheet boundaries, and multiple records are lost. The regex extractor maps only the next row after the first recognized header.
- Local extraction uses labeled regexes. Its line items are lines ending in a two-decimal amount, with the entire line treated as description. Quantity and unit price are absent.
- The optional OpenAI path requests a JSON object and normalizes it. It has no request timeout, validates only JSON parse/normalization, and a provider error marks the complete document failed. It avoids the call when the key is absent.
- `normalizeInvoice` returns string amounts/dates, nullable named fields, and line items containing description and amount only. There is no provenance or OCR confidence metadata.
- Validation covers required fields, basic numeric arithmetic, duplicate invoice number/supplier pairs, and values that disagree among documents sharing an invoice number.
- `tests/extract.test.js` has five helper-level tests. It does not process real fixture files or cover parsers, OCR, API compatibility, failure cleanup, model errors, or resource limits.
- `npm audit` reports two high-severity advisories under the direct npm `xlsx` dependency and no npm-registry fix.

## Identified bugs and missing functionality

1. Mixed PDFs are mishandled: a single digital-text page suppresses OCR of every scanned page. Page-specific source/page metadata is not retained.
2. There is no PDF page-count, rendered-image dimension, aggregate text, or per-page OCR time bound. PDF errors are document-level only.
3. Image types are trusted by extension; files are not signature/dimension checked, multipage TIFF is not handled page by page, and OCR confidence is discarded.
4. Workbook sheets are flattened without row/sheet provenance. Only a single row after a header is considered, and multiple invoice rows or invoices per sheet cannot be returned.
5. Formula handling is implicit, dates/numbers are converted to display strings before extraction, and sheet header/row limits are absent.
6. Line item quantity/unit price are unsupported. Local item detection can misclassify ordinary text ending in an amount.
7. OpenAI calls have no timeout or abort handling; response envelope and item shape can fail late. OpenAI errors do not fall back to local extraction.
8. Date and numeric normalization are inconsistent, and source provenance is missing.
9. Upload cleanup and parser limits are incomplete; the worker isolation reduces impact but does not itself remove a vulnerable parser version.
10. Existing tests do not give meaningful evidence for supported-format acceptance criteria.

## Security and technical risks

- The npm registry `xlsx` package is advisory-affected. The upstream SheetJS CDN currently distributes a patched compatible package. A pinned upstream tarball can preserve the `xlsx` import and XLS/XLSX/CSV behavior; dependency provenance and `npm audit` output must be checked after migration.
- Tesseract language data may need a first-run download. Poppler is an external binary required for scanned-PDF page rendering.
- OCR and workbook processing are CPU/memory intensive. Bounded per-file, page, pixel, row, column, worker, and request limits are needed; a serial in-process queue is not a scale claim.
- User-supplied files need signature checks, and raster decompression must be bounded before OCR.

## Proposed changes

1. Keep Express/React/API contracts and change document content internally to page/sheet/row-aware records.
2. Use `pdf-parse`'s page callback to keep digital pages and OCR only textless pages, preserving order and recording page errors/source.
3. Verify magic bytes, cap image dimensions, handle multipage TIFF, and capture Tesseract confidence; use preprocessing only on temporary copies.
4. Parse each worksheet separately, identify header rows, map aliases, emit every nonempty invoice row with sheet/row provenance, and apply row/column limits.
5. Replace npm `xlsx` with the pinned upstream patched tarball if regression tests confirm API compatibility.
6. Normalize invoice dates, decimal amounts, nullable line-item quantity/unit price/amount, source, and uncertainty without synthesizing values.
7. Add bounded OpenAI requests and robust JSON envelope/schema validation while preserving the no-key local path and API response shape.
8. Add actual synthetic fixture files and exercise the real parser functions, including mixed PDF and multi-row/multi-sheet cases; use mocks only for external OpenAI calls.
9. Update README/checklist with measured test coverage, environment needs, and residual limits.

## Files expected to be modified or added

- Modify: `server/extract.js`, `server/spreadsheet-worker.js`, `server/validation.js`, `server/index.js`, `package.json`, `package-lock.json`, `README.md`, `docs/ASSIGNMENT-CHECKLIST.md`, and existing tests.
- Add focused helpers/tests/fixtures only where needed, expected under `server/`, `tests/fixtures/`, and `tests/`.
- This audit is the requested `docs/MILESTONE-1-AUDIT.md` artifact. No unrelated frontend redesign is planned.

## Implementation and verification result

The audit was written before implementation. The following changes were then made within the existing React/Vite + Express application:

- PDF parsing now uses `pdf-parse` 2.x page results. It extracts text by page, OCRs only pages below the usable-text threshold, keeps page order/source/confidence, limits page count and processing time, and removes temporary page images. A real scanned PDF fixture exposed a legacy parser failure on generated PDF cross-reference data, so the parser dependency was upgraded while keeping the application-facing `readDocument` result contract.
- Image parsing validates signatures, dimensions and multipage TIFF counts, auto-rotates from EXIF metadata, preprocesses in memory with Sharp, and uses Tesseract confidence. Originals remain unchanged.
- Spreadsheet decoding now uses an isolated SheetJS worker, retaining workbook/sheet/row/cell order and provenance. Header mapping extracts multiple invoices and line rows, cached formula values are preserved, and blank/missing/corrupt cases are covered.
- Invoice normalization now standardizes recognizable dates and decimal amounts, retains nulls, provides line item quantity/unit price/amount, and keeps source references. OpenAI calls have a timeout, response-shape checks, and local fallback; no key means no call.
- Validation now checks invalid numbers, invoice and line arithmetic, duplicates, and cross-document conflicts. The existing first `invoice` object remains in API responses and the new `invoices` array is additive.
- Replaced the advisory-affected npm-registry `xlsx` package with the upstream SheetJS 0.20.3 package tarball. `npm audit --json` reports zero findings in the current lockfile.

Verification performed in this environment:

- `npm test`: 27 passed, 0 failed. Tests include actual digital/scanned/mixed/blank/corrupt PDFs, real JPG/PNG/TIFF OCR, multipage TIFF, XLSX/XLS/CSV, API smoke behavior, cleanup, and mocked OpenAI error/timeout/schema behavior.
- `npm run build`: passed.
- `npm run evaluate`: 21/21 exact labeled field matches on the same four synthetic snippets before and after; the normalized date is the expected output. Mean local rule time was 0.539 ms before and 0.649 ms after. Ten parser fixtures averaged 453.8 ms in the recorded run.
- `npm audit --json`: zero vulnerabilities reported.
- `git diff --check`: passed (Git emitted only working-copy line-ending notices).

Milestone 1 acceptance checks and remaining limits are recorded in `docs/ASSIGNMENT-CHECKLIST.md`. Synthetic tests do not establish employer-document accuracy or production scale. A real OpenAI account was not used. This result does not claim production readiness and does not include Milestone 2 work.
