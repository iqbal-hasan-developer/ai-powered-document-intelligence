# AI prompts and disclosure

## Runtime extraction

PDF and image text can be sent to OpenAI when `OPENAI_API_KEY` is configured. The default extraction model is `gpt-4o-mini`, configurable through `OPENAI_MODEL`. The request uses temperature zero and a strict JSON schema. The exact system message in `server/extract.js` is reproduced below.

> Extract only invoice data supported by the source. Return one JSON object with invoiceNumber, invoiceDate, supplierName, customerName, subtotal, tax, total, currency, lineItems, and uncertainFields. Use null for missing scalar fields. Never guess, calculate, or copy nearby values into missing fields. Each line item has nullable description, quantity, unitPrice, and amount. List field names whose source text is ambiguous in uncertainFields. Do not return numeric confidence scores.

The user message is the extracted text limited to its first 30,000 characters. The exact response schema and normalization are defined in `extractWithLLM` in `server/extract.js`. The schema requires all named fields, nullable scalar strings, an uncertainty list, and line items with nullable string fields. Provider errors fall back to local extraction. Spreadsheet extraction uses the local worksheet mapper.

## Embeddings

`server/search.js` sends text inputs to the OpenAI embeddings endpoint using `text-embedding-3-small` by default, configurable through `OPENAI_EMBEDDING_MODEL`. There is no chat system prompt for embeddings. The application assembles bounded chunks of invoice fields, line items, source references and raw text, then averages the returned vectors for each document. Search queries can also be embedded. Missing or failed embeddings leave keyword search available. Provider tests use local responses and live account behavior remains unverified.

## Local processing

PDF text extraction, Tesseract OCR, spreadsheet parsing, validation, duplicate detection, comparisons and review workflows use local code. Spreadsheet line amounts can be calculated from valid quantity and unit price and are marked as calculated. Arbitrary spreadsheet formulas are not executed.

## AI-assisted development

AI assistance was used for drafting and revising application code, tests, documentation and evaluation scripts. Codex assisted with the submission documentation, benchmark and walkthrough preparation. The developer should review the source and disclose assistance according to the submission rules. Earlier development tool versions and usage details are not recorded here.
