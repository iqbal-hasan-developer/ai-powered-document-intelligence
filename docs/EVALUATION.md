# Evaluation report

## Synthetic extraction baseline

Command: `npm run evaluate`

The evaluator contains four hand-labelled synthetic invoice text snippets. It compares exact values for 21 labelled fields and measures local regex extraction time using `performance.now()`.

| Metric | Result |
| --- | ---: |
| Documents | 4 |
| Labelled fields | 21 |
| Exact field accuracy before Milestone 1 | 100% (21/21) |
| Mean extraction time before Milestone 1 | 0.539 ms per snippet in the recorded run |
| Exact field accuracy after Milestone 1 | 100% (21/21) |
| Mean extraction time after Milestone 1 | 0.649 ms per snippet in the recorded run |

The same four synthetic snippets and 21 labeled fields are used for the before/after comparison. The date label for the U.S.-style example is now the normalized ISO value (`2026-12-21`), matching the documented invoice contract. The measured time is for in-process rules over tiny strings. It excludes upload, PDF parsing, OCR, spreadsheet parsing, LLM calls, storage, and network time. Four synthetic snippets do not represent business invoice variability and do not establish production accuracy.

## End-to-end fixture timing after Milestone 1

Command: `npm run evaluate` (one local run; timings are machine and cache dependent)

| Fixture | Result | Elapsed |
| --- | --- | ---: |
| Digital PDF | 1 page extracted | 82.4 ms |
| Scanned PDF | 1 page OCR | 666.4 ms |
| Mixed PDF | 2 pages, digital + OCR | 646.6 ms |
| JPG | OCR | 519.2 ms |
| PNG | OCR | 703.4 ms |
| TIFF | OCR | 677.1 ms |
| Multipage TIFF | 2 pages OCR | 1,038.3 ms |
| XLSX | 2 sheets, 3 invoice records | 82.0 ms |
| XLS | 2 sheets, 3 invoice records | 64.8 ms |
| CSV | 1 sheet, 2 invoice records | 58.1 ms |

Mean parser time across these ten fixtures was 453.8 ms. Synthetic documents only; this is not a production throughput estimate.

## Verification performed

- Automated tests cover labeled extraction, missing-field behavior, arithmetic mismatch, duplicate detection, and spreadsheet header mapping.
- Production frontend build completed successfully.
- Manual API smoke flow uploaded a CSV invoice, parsed a spreadsheet-style header row, reprocessed it, saved a manual correction, and filtered the reviewed result.
- The suite processes real synthetic fixture files through PDF, OCR, and spreadsheet parsers. OCR output is not scored against a representative labeled scan set.

## Required next evaluation for a defensible submission

Run a labelled holdout set that includes digital PDFs, scanned PDFs, photos of varied quality, XLS/XLSX/CSV sheets, multi-page invoices, duplicates, and corrupt files. Report field precision/recall, per-format success rate, manual-review rate, failure rate, and p50/p95 processing time. Keep the test set and extraction output so the reported result can be reproduced.
