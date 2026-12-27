# Proposed database schema

This is a relational design for a future database migration. The current application uses `data/documents.json` and `data/comparisons.json`; the tables below are not currently created or queried by the app. UUIDs are application-generated. JSON columns preserve parser-specific metadata where a fixed relational shape would discard information.

Type conventions for the conceptual model: IDs and foreign keys are `UUID`; timestamps are `TIMESTAMPTZ`; names, statuses, codes, paths, and messages are `TEXT`; ordinals and counts are `INTEGER`; monetary and quantity values are `NUMERIC` at a precision chosen to match the supported currencies and source documents; nullable invoice values remain nullable. `JSONB` represents provenance, snapshots, arrays, and provider-specific metadata. `vector(dimensions)` is optional and depends on the selected database extension; the schema does not prescribe or require one.

## Tables

| Table | Key columns and purpose |
| --- | --- |
| `documents` | `id UUID PK`, `filename`, `media_type`, `status`, `processing_status`, `review_status`, `storage_key`, `raw_text`, `extraction_method`, `error`, `uploaded_at`, `processed_at`, `updated_at`, `extraction_metadata JSON`. One row per upload. Store a managed storage key rather than an absolute filesystem path. |
| `invoices` | `id UUID PK`, `document_id UUID FK`, `ordinal`, invoice number/date, supplier/customer, subtotal/tax/total/currency, `source JSON`, `uncertain_fields JSON`, `created_at`. Unique `(document_id, ordinal)`. One document can contain multiple invoices. |
| `invoice_line_items` | `id UUID PK`, `invoice_id UUID FK`, `ordinal`, description, quantity, unit price, amount, `source JSON`. Unique `(invoice_id, ordinal)`. |
| `validation_results` | `id UUID PK`, `document_id UUID FK`, optional `invoice_id UUID FK`, `generated_at`, `summary JSON`. |
| `validation_issues` | `id UUID PK`, `validation_result_id UUID FK`, `code`, `field`, `severity`, `message`, `source JSON`. Keep this child table if issue-level queries or reporting are needed. |
| `processing_history` | `id UUID PK`, `document_id UUID FK`, `status`, `occurred_at`, `reason`, `details JSON`. Append-only status transitions. |
| `correction_history` | `id UUID PK`, `document_id UUID FK`, `invoice_id UUID FK`, `field_path`, `previous_value JSON`, `updated_value JSON`, `reviewer_id UUID NULL`, `reason`, `occurred_at`. |
| `comparison_results` | `id UUID PK`, `comparison_type`, `status`, `created_at`, `result JSON`. |
| `comparison_documents` | `comparison_id UUID FK`, `document_id UUID FK`, `side`, primary key `(comparison_id, document_id, side)`. |
| `document_embeddings` | `document_id UUID PK/FK`, `provider`, `model`, `input_hash CHAR(64)`, `dimensions`, `vector`, `updated_at`. Use a native vector type/index only when supported and measured; otherwise a vector extension or serialized numeric array can be used. |

## Provenance

Keep provenance on every extracted invoice and line item. `source JSON` can contain `kind`, `pages`, `sheet`, `rows`, header row, and source column names. When provenance queries need to be indexed, split it into normalized columns such as `source_kind`, `page_number`, `sheet_name`, `header_row`, and `row_number`; use child rows for multiple page or row references. Do not discard raw source coordinates during normalization or reviewer correction.

## Relationships and indexes

- `documents` 1-to-many `invoices`, `processing_history`, `validation_results`, and `correction_history`.
- `invoices` 1-to-many `invoice_line_items`; invoices and line items cascade only under an explicit document-retention policy.
- `comparison_results` many-to-many `documents` through `comparison_documents`.
- `document_embeddings` is optional and one-to-one with `documents`; missing embeddings remain valid and use keyword search.
- Index `documents(status, uploaded_at, id)`, `documents(review_status, updated_at)`, `invoices(document_id, ordinal)`, normalized invoice identity fields used for duplicate checks, `processing_history(document_id, occurred_at)`, and `correction_history(document_id, occurred_at)`.
- Add unique constraints only where normalization rules are fixed. Duplicate candidates should remain reviewable records rather than being rejected by a broad uniqueness constraint.

## Migration considerations

Migrate one document at a time in a transaction, preserving document IDs, invoice order, source metadata, review state, processing history, corrections, comparison snapshots, and embedding hashes. Verify row counts and representative provenance before switching reads. Retain source files under managed storage keys. This proposal does not specify a production database, retention policy, authorization model, or vector index provider.

## Calculated spreadsheet amounts

Line items retain their worksheet and row in source metadata. A calculated amount also records its method and original cell state in `source.amount`. Manual amount corrections retain provenance and mark the amount as manual. These fields map to the proposed `invoice_line_items.source JSON` column. The live JSON store holds the same metadata in each invoice record.
