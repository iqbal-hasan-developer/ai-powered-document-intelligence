# Milestone 1 acceptance checklist

Verified on the synthetic fixtures and local toolchain on 2026-12-23. “Complete” means the checked behavior passed in this environment; it does not claim production readiness.

| Acceptance criterion | Status | Evidence / limit |
| --- | --- | --- |
| Digital PDF extraction | Complete | `tests/document-processing.test.js`; ordered page content and metadata. |
| Scanned PDF OCR | Complete | Real Poppler render + English Tesseract OCR fixture. |
| Mixed digital/scanned PDF | Complete | Per-page digital/OCR routing and source metadata. |
| Multi-page PDF order | Complete | Two-page digital and mixed fixtures preserve page numbers and order. |
| JPG, PNG, TIFF processing | Complete | Real OCR fixtures for each format; multi-page TIFF also tested. |
| XLSX, XLS, CSV processing | Complete | Real file fixtures parsed through the production worker path. |
| Multiple sheets and rows | Complete | Two-sheet workbooks, multiple rows, blank row, and row provenance asserted. |
| Line item description/quantity/unit price/amount | Complete | Nullable normalized shape and spreadsheet extraction tested; no missing values are synthesized. |
| Consistent extraction structure | Complete | Local and mocked model response use normalized nullable invoice records. |
| Malformed document errors | Complete | Corrupt PDF/workbook and invalid image rejection tested; API queue remains responsive. |
| Frontend operational | Complete | Vite production build and Playwright browser walkthrough succeed; extracted record rendered and corrected in UI. |
| Existing API response compatibility | Complete | API smoke verifies legacy `invoice` alongside additive `invoices`, correction, search, and delete. |
| Automated processing tests | Complete | 27 tests pass, including real parser fixtures and mocked OpenAI behavior. |
| Regression tests | Complete | Existing helper tests retained and pass. |
| Production build | Complete | `npm run build` succeeds. |
| Documentation and limitations | Complete | README, audit, evaluation, and this checklist updated. |
| Dependency security review | Complete for current npm audit | `npm audit --json`: 0 findings; upstream SheetJS tarball used. |

## Assignment work map

| Brief item | Implementation | Evidence / limit |
| --- | --- | --- |
| Task 1: multiple PDFs, images, TIFF, Excel, CSV; multi-page and multi-sheet; poor/corrupt inputs | `server/extract.js`, `server/spreadsheet-worker.js` | Digital PDFs, scanned PDF page OCR, image OCR, and worksheet parsing are implemented. Corrupt/unsupported files produce failed jobs. OCR uses Tesseract English and depends on Poppler for scanned PDFs. |
| Task 2: invoice fields, line items, JSON; missing/uncertain values | `server/extract.js` | Rules path plus optional OpenAI JSON path; unknown values remain null. LLM call path requires the user's API key and was not live-tested. |
| Task 3: missing/invalid values, duplicates, arithmetic, manual review | `server/validation.js` | Missing required fields, invalid numeric/date values, subtotal/tax/total mismatch, line-item mismatch, duplicate invoices, and same-invoice cross-document conflicts are flagged. |
| Task 4: REST API, status, corrections, failed-job retry, background work | `server/index.js` | Upload, list/search, detail, patch, source, and retry endpoints; serial in-process queue. |
| Task 5: metadata, extracted text, results, errors, history; keyword/semantic search | `server/store.js`, `README.md` | Local JSON persistence with proposed relational schema. Optional vector similarity with OpenAI embeddings; keyword fallback. Not a production database or distributed index. |
| Task 6: upload, progress, inspect, correct, search | `src/main.jsx`, `src/styles.css` | Browser dashboard with queue polling, filters, detail drawer, source link, issue list, corrections, and reprocess action. |
| Task 7: tests and evaluation | `tests/`, `scripts/evaluate.js`, `docs/EVALUATION.md` | Automated tests and a synthetic labelled baseline. No production accuracy or scale claim is made. |
| Deliverable: source repo and setup | root files, `README.md` | Git repository, npm lockfile, setup/run instructions. |
| Deliverable: architecture and database schema | `README.md` | Architecture flow and relational schema proposal. |
| Deliverable: recorded walkthrough | `artifacts/document-intelligence-walkthrough.webm`, `docs/WALKTHROUGH.md` | Automated screen recording shows upload, processing, review correction, and search using synthetic data. |
| Deliverable: AI prompts/disclosure | `docs/PROMPTS_AND_AI_DISCLOSURE.md` | Prompt and assistance disclosure included. |

## Remaining limitations

- A representative labelled document set from the employer was not supplied, so reported extraction accuracy is only for synthetic invoice snippets. OCR fixtures test successful pipeline execution, not field-level OCR accuracy.
- LLM extraction and embedding behavior requires an API key and external network access; this path has not been tested with a real account.
- OCR uses English. EXIF rotation is applied to image files; automatic deskew and text-orientation detection are not implemented.
- Spreadsheet formulas use cached results and are not recalculated. Unusual layouts may be reported as unmapped for review.
- Production claims for scale, security, uptime, field accuracy, and OCR success rate are outside this local MVP's evidence. The app remains a single-user local demo without authentication, malware scanning, encryption at rest, or a durable distributed queue.
