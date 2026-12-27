# Milestone 2 implementation notes

## 1. Existing repository audit

Milestone 1 already provided normalized invoice records, source page/sheet/row metadata, a small validation helper, JSON document persistence, a correction endpoint, and a review drawer. The existing validation had a fixed two-cent tolerance, weak provenance, and duplicate checks mixed into arithmetic rules. It did not validate required values consistently or distinguish incomplete calculations from actual mismatches. The correction endpoint replaced invoice values without preserving their previous values. Processing and review shared one status, and the server could mark a document reviewed after a correction without an explicit reviewer action. No standalone duplicate or comparison persistence existed.

Milestone 2 keeps the React/Vite + Express architecture and the current processing `status` values. It adds a separate `reviewStatus` and stores comparison snapshots in a second JSON file beside the existing document JSON store.

## 2. Validation rules

`server/validation.js` returns findings without mutating invoice data. Each finding has a stable `ruleId`, severity (`error`, `warning`, `info`), field/component, expected and actual values, explanation/message, `sourceDocumentId`, and page/sheet/row provenance when the invoice provides it. The old `code` and `message` aliases remain for compatibility.

Default required fields are invoice number, supplier, and total. Customer, invoice date, subtotal, tax, and currency are reported as missing warnings when absent; callers can override the required-field list per validation run. Invalid calendar dates and nonnumeric values are errors. Negative financial values are warnings because credits and reversals can be legitimate. Missing line-item description is a warning; missing quantity, unit price, or amount is informational and never causes a fabricated arithmetic result.

## 3. Reconciliation and rounding

- Line item: `quantity × unitPrice` is compared with amount only when all three values are numeric.
- Subtotal: if every line amount is present, the expected subtotal is `sum(line amounts) - discount + additional charges + other adjustments scoped to subtotal`. A mismatch is a warning because an invoice may contain unmodeled adjustment details.
- Tax: if a tax breakdown and scalar tax both exist, the breakdown is checked against tax. A complete tax breakdown can supply the tax total for reconciliation.
- Total: when subtotal, tax, and total are available, `subtotal + tax + other adjustments scoped to total` is compared with total. Missing tax is not assumed to be zero; the result is informational/incomplete.
- Optional `discount`, `additionalCharges`, `taxes`, and `otherAdjustments` fields are supported by normalization and manual correction. `otherAdjustments` entries require a description, numeric amount, and explicit `subtotal` or `total` scope. Missing amount/scope produces informational incomplete reconciliation and suppresses a potentially false mismatch. These fields are not currently extracted as dedicated values by the local or OpenAI extraction prompt.

`FINANCIAL_ROUNDING_TOLERANCE` defaults to `0.02` and is bounded to currency minor-unit precision: two-decimal currencies use up to `0.01`, three-decimal currencies `0.001`, and zero-decimal currencies `0.5`. A validation or comparison request may supply an explicit tolerance from 0 through 100, which overrides the currency default. A small floating-point epsilon is applied at the boundary.

## 4. Duplicate matching

`server/duplicates.js` compares distinct invoice records, including records within the same document or worksheet. It never compares a record with itself and emits each index pair once. Exact candidates require equal normalized supplier and invoice number, matching total and currency, and no conflict in available date, customer, subtotal, or tax values. Supplier names are normalized for case and repeated whitespace only. Missing supplier identity with a matching invoice number is potential, not exact; known different suppliers are not duplicate candidates. Missing invoice numbers can produce a potential duplicate only when supplier, customer, date, currency, and total all agree. Amount alone is never sufficient. The API scan is capped at 1,000 invoice records. Sheet and row references are preserved. No record is deleted or merged by matching.

## 5. Cross-document comparisons

`server/comparison.js` is independent of parsing and persistence. PDF-to-PDF and PDF-to-spreadsheet comparisons first match normalized invoice number and supplier. Supplier matching ignores casing and repeated whitespace only; punctuation, aliases, and spelling differences remain distinct. Invoice number alone never establishes identity. A matching number with a conflicting or missing supplier is reported as ambiguous and does not produce field-level conflicts. When an invoice number is missing on either side, a unique supplier/date/currency/total match can be used, with customer agreement when both values are available. Multiple candidates remain ambiguous; the code does not select one arbitrarily. Records without a candidate remain unmatched.

Matched pairs compare invoice number, supplier, customer, date, currency, subtotal, tax, total, and line descriptions/amounts where available. Field results include status, severity, values, and explanation. Document references preserve IDs and filenames; record references preserve invoice index and original page/sheet/row provenance. Each request accepts up to five documents per group and 100 invoice records total. The store retains the latest 200 comparison snapshots in `comparisons.json`.

## 6. Review status and correction history

The explicit `reviewStatus` values are `pending`, `in_review`, `reviewed`, and `needs_attention`. Existing processing `status` values remain unchanged for list filters and upload clients. A processed document with error findings starts at `needs_attention`; otherwise it starts at `pending`.

The existing invoice patch endpoint validates an allowlist of invoice fields, reruns validation, and appends correction events with field path, previous value, updated value, timestamp, optional reason, and `reviewerId: null`. Line-item edits retain the existing page, sheet, and row provenance even when the payload omits it or sends an empty source object. Provenance cannot be replaced by new values. New line items receive no fabricated source; removed lines do not transfer their source to new lines. Tax edits are recorded per field. This local application has no authentication and does not invent reviewer identities.

Moving a document to `reviewed` is rejected while error findings remain unless the request includes an override reason of at least five characters. The override reason and status transition are appended to `reviewStatusHistory`. Warnings and informational findings do not block review.

## 7. API changes

- `POST /api/documents/:id/validate` — rerun validation; optional `requiredFields` and `roundingTolerance`.
- `GET /api/documents/:id/validation` — retrieve results and severity summary.
- `GET /api/duplicates?documentId=` — retrieve exact and potential duplicate pairs.
- `POST /api/comparisons/pdf-pdf` — compare left/right groups of PDF documents.
- `POST /api/comparisons/pdf-spreadsheet` — compare PDF and XLSX/XLS/CSV groups.
- `GET /api/comparisons` and `GET /api/comparisons/:id` — retrieve persisted comparison results.
- `PATCH /api/documents/:id/review-status` — change review status with override gate.
- `GET /api/documents/:id/history` — retrieve correction and review-status histories.
- Existing `PATCH /api/documents/:id` now records corrections and reruns validation; its request/response shape remains compatible.

Malformed option payloads return 400, unknown IDs return 404, and not-yet-processed or blocked review transitions return 409. Public document responses continue to omit storage paths and embeddings. Processing failures return a generic message rather than parser filesystem details.

## 8. Tests and verification

Milestone 2 adds deterministic tests for financial validation, duplicate matching, ambiguous and unmatched comparisons, correction normalization, review gates, history, and API routes. Review-fix regression coverage includes individual line-item edits, empty and modified source properties, new and deleted line items, same-number invoices from different suppliers, conservative supplier normalization, uncertain identity, same-document duplicates, worksheet provenance, and duplicate pair uniqueness. API fixtures are synthetic and AI services are not called. The API test verifies comparison JSON persistence and that correcting one document leaves another document unchanged.

Independent review-fix verification was run in the intended Windows development environment:

- `npm test`: 68 passed, 0 failed. This includes Milestone 1 document processing and PDF/OCR fixtures, API integration coverage, the browser review smoke test, and the new provenance, identity, duplicate, and review regressions.
- `npm run build`: passed with Vite 8.4.5.
- `git diff --check`: passed; Git printed only working-copy LF-to-CRLF notices.
- `npm audit --json`: 0 vulnerabilities across 213 dependencies; no dependencies were changed.

`.gitignore` now excludes environment-specific `.env.*` files except `.env.example`, generated data/uploads, build output, temporary files, logs, and Playwright output. The verified nested clone contains only `.git` metadata and `.gitattributes`, but its recursive removal was blocked by the environment's action policy; it remains untracked and untouched. No test fixtures or main-repository history were removed or modified for cleanup.

## 9. Known limitations and incomplete requirements

- JSON files are local, single-process persistence without transactions, locking, or crash-safe atomic replacement. Comparison snapshots are capped at 200 entries.
- Exact/fallback duplicate rules are intentionally deterministic, not fuzzy entity resolution. Supplier aliases and OCR spelling variants are not reconciled automatically.
- Missing supplier identity, dates, or values may prevent a match. Comparisons report unmatched/ambiguous records rather than guessing.
- Discount, additional charge, tax-component, and other-adjustment fields can be entered manually but are not extracted by the current extraction rules/prompt. Other fees, withholding, tax-inclusive prices, credits, and jurisdiction-specific formulas may require human review.
- The comparison API supports groups of several documents; the current UI starts a comparison with one document on each side. Users can run multiple pairwise comparisons.
- There is no authentication, authorization, reviewer account, distributed persistence, or multi-user safety. Reviewer IDs remain null.
- Synthetic test cases validate logic and API behavior; they do not establish real-world duplicate precision, financial accuracy, or business acceptance.
- Supplier identity normalization intentionally does not merge punctuation variants, aliases, transliterations, or OCR errors. These can leave a genuine match ambiguous or unmatched.

Milestone 2 only; no Milestone 3 work is included.
