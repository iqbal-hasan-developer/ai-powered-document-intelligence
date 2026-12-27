# Assignment acceptance checklist

This checklist describes the current local application. The original assignment covers Tasks 1–7 and nine deliverables. Verification is limited to the local toolchain and the datasets described in [EVALUATION.md](EVALUATION.md).

| Task | Implementation and evidence | Scope and limits |
| --- | --- | --- |
| 1. Document processing | `server/extract.js`, `server/spreadsheet-worker.js`, `tests/document-processing.test.js`, `tests/spreadsheet-invoices.test.js` | Digital and scanned PDF, JPG, PNG, TIFF, XLSX, XLS and CSV. OCR is English. A generated 1,000-page digital PDF was tested with the page cap raised from its default of 100. Large scanned workloads remain unverified. |
| 2. AI extraction | `server/extract.js`, `server/spreadsheet-amounts.js`, OCR extraction tests | Structured nullable invoice fields and line items, optional OpenAI extraction, local fallback, calculated spreadsheet amounts with provenance. Provider responses are tested with mocks; live provider calls remain unverified. |
| 3. Validation | `server/validation.js`, `server/duplicates.js`, `server/comparison.js` and corresponding tests | Missing values, numeric and arithmetic checks, duplicate candidates, field-level PDF-to-PDF and PDF-to-spreadsheet comparison. Ambiguous matches remain for review. |
| 4. Backend API | `server/index.js`, `tests/api-smoke.test.js`, `tests/deadline-queue.test.js` | Upload, status, results, search, corrections, review and retry. Jobs run serially in a single process. |
| 5. Storage and search | `server/store.js`, `server/search.js`, `tests/persistence.test.js`, `tests/search.test.js` | JSON snapshots and uploaded originals, restart recovery, keyword search and optional embedding similarity. Provider tests use local responses. Relational schema is a proposal. |
| 6. Frontend | `src/main.jsx`, `tests/review-browser.test.js`, `tests/spreadsheet-invoices.test.js` | Upload, progress, review, correction history, comparisons, search and calculated-amount labels. |
| 7. Testing and evaluation | `tests/`, `scripts/evaluate.js`, `scripts/evaluate-original-invoices.js`, `evaluation/original-invoices.json` | Synthetic text and parser results plus a separate four-invoice spreadsheet API benchmark. See the evaluation report for definitions and limits. |

## Deliverables

| Deliverable | Location |
| --- | --- |
| Source repository | Git working tree, application source, lockfile and tests |
| README and setup | `README.md`, `.env.example` |
| Architecture and schema | README architecture diagram, `docs/DATABASE-SCHEMA.md` |
| Working API and frontend | `server/`, `src/` |
| Processing pipelines | `server/extract.js`, `server/spreadsheet-worker.js` and extraction helpers |
| Tests and results | `tests/` and final verification summary in `docs/EVALUATION.md` |
| Evaluation report | `docs/EVALUATION.md`, `evaluation/original-invoices.json` |
| Walkthrough | `artifacts/ledgerline-submission-walkthrough.webm`, `docs/WALKTHROUGH.md` |
| AI prompts and disclosure | `docs/PROMPTS_AND_AI_DISCLOSURE.md` |

## Remaining limits

The local JSON store and serial queue do not provide distributed coordination. The app has not been benchmarked at the scenario's daily volume. The original spreadsheet benchmark covers four labeled files, and the synthetic parser run does not measure end-to-end extraction accuracy for scans. Live AI extraction and semantic search remain unverified. The relational schema is a migration design.
