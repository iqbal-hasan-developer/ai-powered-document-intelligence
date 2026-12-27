# Application walkthrough

## Submission recording

[Expanded walkthrough](../artifacts/ledgerline-submission-walkthrough.webm) is a 26.28-second, 1440 × 900 browser recording of the working local application.

The recording uploads the existing digital and scanned PDF fixtures, opens the original standard XLSX and scrolls to its calculated amounts, corrects the total in the existing CSV fixture, runs a PDF-to-spreadsheet comparison, and searches for the spreadsheet invoice number. The selected PDF and spreadsheet have different invoice identities, so the comparison reports unmatched records. No matching result was fabricated.

The original [short recording](../artifacts/document-intelligence-walkthrough.webm) remains available.

## Reproduce

Build the frontend with `npm run build`, then run `node scripts/record-submission-walkthrough.mjs`. Playwright Chromium, Poppler and local OCR dependencies must be available. The script uses a new temporary data directory and leaves it in place. It disables the optional provider and refuses to overwrite the default output file. Set `WALKTHROUGH_OUTPUT` to a new path to record another copy.

The script uses the checked-in fixture files and the application's actual API and interface. The CSV correction is calculated from its extracted subtotal and tax.
