# Assignment checklist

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

## Known submission gaps

- A representative labelled document set from the employer was not supplied, so reported accuracy is only for synthetic invoice snippets.
- LLM extraction and embedding behavior requires an API key and external network access; this path has not been tested with a real account.
- Production claims for scale, security, uptime, field accuracy, and OCR success rate are outside this local MVP's evidence.
