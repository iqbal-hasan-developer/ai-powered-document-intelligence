# Application walkthrough recording

## Recording

The screen recording at `../artifacts/document-intelligence-walkthrough.webm` shows the dashboard, CSV upload and processing, a total mismatch flagged for review, a manual correction, and invoice search. It uses the synthetic `samples/demo-invoice.csv` only. No API key or customer data appears.

## Suggested 2-minute walkthrough

1. Start the app with `npm run dev` and open the local Vite URL.
2. Upload the synthetic `samples/demo-invoice.csv` invoice.
3. Show queued/processing status, then open the finished document.
4. Review extracted fields and validation checks; correct a field and save.
5. Search for the invoice number and show status filtering.
6. Trigger reprocessing and explain the optional LLM setting and human-review boundary.
7. Close with the README's production limitations: local JSON storage, single-process queue, no authentication, and the need for a representative evaluation set.

Regenerate it with `npm run walkthrough`. Install the Playwright browser first with `npx playwright install chromium`. Do not use API keys or customer data in recordings.
