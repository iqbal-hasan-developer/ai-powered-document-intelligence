# Evaluation report

## Synthetic labeled text and parser fixtures

Run `npm run evaluate` to reproduce the synthetic evaluation. Four hand-labeled text snippets are scored by exact field equality using local rules. Missing and incorrect predictions are counted separately. The ten fixture files measure parser execution and elapsed time. A successful parser return does not establish correct invoice extraction.

The historical measured run reported 21/21 correct fields, zero missing and zero incorrect predictions, and 0.659 ms mean local extraction time per snippet. All ten parser fixtures returned successfully.

| Type | Fixtures | Success | Failure | Mean | p50 | p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| PDF | 3 | 3 | 0 | 587.5 ms | 827.0 ms | 849.0 ms |
| Image | 4 | 4 | 0 | 965.9 ms | 899.7 ms | 1,352.0 ms |
| Spreadsheet | 3 | 3 | 0 | 68.0 ms | 66.2 ms | 76.8 ms |

Historical overall parser mean, p50 and p95 were 583.0, 708.6 and 1,352.0 ms. Parser success was 100% and failure was 0%.

A fresh local run reported 21/21 correct fields and 1.554 ms mean text extraction time. All 10/10 parser fixtures succeeded. Overall parser mean, p50 and p95 were 605.5, 750.0 and 1,456.8 ms. PDF, image and spreadsheet mean times were 588.3, 1,019.4 and 70.7 ms respectively. Timing varies by machine, OCR setup and cache state.

The text timing excludes upload, OCR, storage, network and provider calls. The parser timing excludes API upload and review. These small synthetic sets do not establish production accuracy, throughput or document-level extraction success.

## Separate original-spreadsheet API benchmark

Run `node scripts/evaluate-original-invoices.js` from the project root. The script starts an isolated API with local extraction, uploads the four original test files from `tests/fixtures/spreadsheet-originals/`, polls their results and compares them with `evaluation/original-invoices.json`. It leaves its isolated data directory in the system temporary directory and prints its location.

The labels come from the user-supplied expected results. They cover eight scalar fields and the line-item count per document. The two XLSX files also have explicitly supplied line-amount labels. These files are the original test uploads, not an independently sampled production dataset.

| Metric | Fresh measured result |
| --- | ---: |
| Exact scalar fields | 32/32 |
| Documents meeting all labeled criteria | 4/4 |
| Document extraction success rate | 100% |
| Document extraction failure rate | 0% |
| XLSX line-amount checks | 10/10 |
| Line-item count checks | 4/4 |

| File | Observed elapsed from batch upload |
| --- | ---: |
| Standard XLSX | 131 ms |
| Multi-sheet XLSX | 241 ms |
| Legacy XLS | 350 ms |
| CSV | 351 ms |

Elapsed times include queue waiting and polling. A document succeeds when processing completes with one invoice, all labeled scalar fields match, the item count matches and any supplied line amounts match. The benchmark does not score unlabeled fields or infer ground truth. It does not measure PDF or OCR end-to-end extraction accuracy, live AI accuracy, or production throughput.

## Verification and limitations

The full automated suite covers real local PDF and image OCR, spreadsheets, API workflows, browser review, validation, comparison, persistence and provider responses using mocks. The final submission verification results are recorded below.

A larger independently labeled set is needed for representative end-to-end PDF, scan and image accuracy. The saved OCR text fixtures exercise additional layouts but do not establish full-document accuracy. A live provider benchmark has not been run.

## Final submission verification

The final local run of `npm test` completed with 118 passed, 0 failed and 0 skipped in 13,240.0213 ms. `npm run build` succeeded with Vite 8.4.5. `git diff --check` passed with line-ending conversion notices. The spreadsheet API benchmark and expanded browser recording were also run separately. These results do not verify live OpenAI behavior or production throughput.
