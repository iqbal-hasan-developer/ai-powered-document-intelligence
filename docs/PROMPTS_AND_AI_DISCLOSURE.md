# AI prompts and disclosure

## Extraction system prompt

> Extract invoice data as JSON with invoiceNumber, invoiceDate, supplierName, customerName, subtotal, tax, total, currency, and lineItems. Return null for missing fields. Never guess or calculate a missing value. Keep amounts as strings.

The application sets temperature to zero and requests a JSON object. The server normalizes the response into a fixed field shape. The prompt and implementation do not provide a separate per-field confidence score; validation issues and human review are the current uncertainty mechanism.

## AI-assisted development disclosure

This project was developed with AI assistance. AI was used to draft and revise application code, tests, documentation, the extraction prompt, and the synthetic evaluation script. The developer should review the implementation, run the documented checks, and disclose AI assistance to the employer as required by the assignment and hiring process.

When `OPENAI_API_KEY` is configured, invoice text is sent to the OpenAI API for extraction and embedding-based search. Keep that integration disabled for documents that are not approved for external processing.
