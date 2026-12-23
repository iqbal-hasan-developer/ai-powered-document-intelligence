# Evaluation report

## Synthetic extraction baseline

Command: `npm run evaluate`

The evaluator contains four hand-labelled synthetic invoice text snippets. It compares exact values for 21 labelled fields and measures local regex extraction time using `performance.now()`.

| Metric | Result |
| --- | ---: |
| Documents | 4 |
| Labelled fields | 21 |
| Exact field accuracy | 100% (21/21) |
| Mean extraction time | 0.539 ms per snippet in the recorded run |

The measured time is for in-process rules over tiny strings. It excludes upload, PDF parsing, OCR, spreadsheet parsing, LLM calls, storage, and network time. Four synthetic snippets do not represent business invoice variability and do not establish production accuracy.

## Verification performed

- Automated tests cover labeled extraction, missing-field behavior, arithmetic mismatch, duplicate detection, and spreadsheet header mapping.
- Production frontend build completed successfully.
- Manual API smoke flow uploaded a CSV invoice, parsed a spreadsheet-style header row, reprocessed it, saved a manual correction, and filtered the reviewed result.
- PDF OCR and image OCR are implemented but not benchmarked against a labelled scan set in this run.

## Required next evaluation for a defensible submission

Run a labelled holdout set that includes digital PDFs, scanned PDFs, photos of varied quality, XLS/XLSX/CSV sheets, multi-page invoices, duplicates, and corrupt files. Report field precision/recall, per-format success rate, manual-review rate, failure rate, and p50/p95 processing time. Keep the test set and extraction output so the reported result can be reproduced.
