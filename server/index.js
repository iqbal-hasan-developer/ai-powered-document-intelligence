import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allComparisons, allDocuments, getComparison, getDocument, recoverInterruptedDocuments, removeDocument, saveComparison, saveDocument, uploadDir } from './store.js';
import { extractInvoice, extractSpreadsheetInvoices, extractWithLLM, fillMissingInvoiceFields, isSupported, mergePageInvoices, normalizeInvoice, readDocument, spreadsheetsWithoutInvoiceHeaders } from './extract.js';
import { validateInvoice } from './validation.js';
import { findDuplicateInvoices } from './duplicates.js';
import { createComparison } from './comparison.js';
import { correctionChanges, normalizeCorrection, reviewStatuses, validationSummary } from './review.js';
import { embedDocument, rankSemanticDocuments } from './search.js';

const app = express();
const port = Number(process.env.PORT || 3000);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
app.use(express.json({ limit: '1mb' }));
app.param('id', (req, res, next, id) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return res.status(400).json({ error: 'Invalid resource identifier.' });
  return next();
});

const upload = multer({
  dest: uploadDir,
  limits: { fileSize: 20 * 1024 * 1024, files: 20 },
  fileFilter: (_req, file, callback) => callback(isSupported(file.originalname) ? null : new Error('Unsupported file type.'), isSupported(file.originalname)),
});

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function documentKind(filename) {
  const ext = path.extname(filename || '').toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (['.xls', '.xlsx', '.csv'].includes(ext)) return 'spreadsheet';
  return 'image';
}

function runDocumentValidation(doc, options = {}) {
  const validationOptions = { ...options, documentId: doc.id };
  doc.invoiceIssues = (doc.invoices || [doc.invoice || {}]).map((invoice) => validateInvoice(invoice, allDocuments(), doc.id, validationOptions));
  doc.issues = [...doc.invoiceIssues.flat(), ...(doc.processingIssues || [])];
  const invoiceResults = doc.invoiceIssues.map((results, invoiceIndex) => ({ invoiceIndex, results }));
  const summary = validationSummary([...invoiceResults, { invoiceIndex: null, results: doc.processingIssues || [] }]);
  doc.validationResults = { documentId: doc.id, generatedAt: new Date().toISOString(), invoiceResults, summary };
  return doc.validationResults;
}

function documentIdsFrom(value, label, max = 10) {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) throw new HttpError(400, `${label} must contain between 1 and ${max} document IDs.`);
  if (value.some((id) => typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) throw new HttpError(400, `${label} contains an invalid document ID.`);
  if (new Set(value).size !== value.length) throw new HttpError(400, `${label} cannot contain duplicate document IDs.`);
  return value;
}

function readyDocuments(ids) {
  const documents = ids.map((id) => getDocument(id));
  if (documents.some((doc) => !doc)) throw new HttpError(404, 'One or more documents were not found.');
  if (documents.some((doc) => ['queued', 'processing', 'failed'].includes(doc.status) || !(doc.invoices?.length || doc.invoice))) throw new HttpError(409, 'All comparison documents must be processed successfully first.');
  return documents;
}

function requireDocumentType(documents, expected, label) {
  if (documents.some((doc) => documentKind(doc.filename) !== expected)) throw new HttpError(400, `${label} must contain only ${expected === 'pdf' ? 'PDF' : 'spreadsheet'} documents.`);
}

async function processDocument(doc) {
  doc.status = 'processing';
  doc.processingStatus = 'processing';
  doc.updatedAt = new Date().toISOString();
  doc.processingHistory ||= [];
  doc.processingHistory.push({ status: 'processing', at: doc.updatedAt });
  doc.processingProgress = { phase: 'starting', pagesCompleted: 0, pagesTotal: null };
  doc.error = null;
  doc.extractionError = null;
  await saveDocument(doc);
  try {
    const content = await readDocument({ path: doc.storagePath, originalname: doc.filename }, {
      onProgress: (progress) => { doc.processingProgress = progress; },
    });
    const text = content.text;
    doc.rawText = text;
    doc.extractionMetadata = { ...content.metadata, pages: content.pages, sheets: content.sheets?.map((sheet) => ({ name: sheet.name, rowCount: sheet.rowCount, columnCount: sheet.columnCount, hidden: sheet.hidden })) || [] };
    let invoices;
    if (content.kind === 'spreadsheet') {
      invoices = extractSpreadsheetInvoices(content.sheets);
      doc.extractionMethod = 'spreadsheet';
    } else if (process.env.OPENAI_API_KEY) {
      try {
        const result = await extractWithLLM(text);
        invoices = [fillMissingInvoiceFields(normalizeInvoice({ ...result.data, source: { kind: content.kind, pages: content.pages.map((page) => page.page) } }), content.pages)];
        doc.extractionMethod = result.method;
      } catch (error) {
        invoices = [mergePageInvoices(content.pages)];
        doc.extractionMethod = 'rules_fallback';
        doc.extractionError = error.message;
      }
    } else {
      invoices = [mergePageInvoices(content.pages)];
      doc.extractionMethod = 'rules';
    }
    doc.invoices = invoices.map((invoice) => normalizeInvoice(invoice));
    doc.invoice = doc.invoices[0] || normalizeInvoice({});
    if (process.env.OPENAI_API_KEY) {
      try { await embedDocument(doc); }
      catch (error) { doc.embedding = null; doc.embeddingHash = null; console.warn(`Embedding skipped for ${doc.filename}: ${error.message}`); }
    } else {
      doc.embedding = null;
      doc.embeddingHash = null;
    }
    const processingIssues = [];
    if (content.kind === 'spreadsheet') {
      for (const sheetName of spreadsheetsWithoutInvoiceHeaders(content.sheets)) processingIssues.push({ code: 'missing_spreadsheet_headers', field: null, severity: 'warning', message: `No recognized invoice header row was found in sheet "${sheetName}".` });
    }
    for (const page of content.pages) {
      if (page.error) processingIssues.push({ code: 'page_processing_error', field: null, severity: 'error', message: `Page ${page.page} could not be processed. Verify the source and local OCR setup.` });
      else if (page.source.includes('ocr') && page.confidence != null && page.confidence < 70) processingIssues.push({ code: 'low_ocr_confidence', field: null, severity: 'warning', message: `OCR confidence for page ${page.page} was ${Math.round(page.confidence)}%. Verify extracted values against the source.` });
    }
    if (text.trim().length < 20) processingIssues.push({ code: 'low_text_extraction', field: null, severity: 'warning', message: 'Very little text was extracted. Check the source image quality and review all fields.' });
    if (doc.extractionError) processingIssues.push({ code: 'llm_fallback', field: null, severity: 'warning', message: 'OpenAI extraction was unavailable; local extraction was used.' });
    const emptyExtraction = doc.invoices.every((invoice) => !invoice.invoiceNumber && !invoice.supplierName && !invoice.total && !invoice.lineItems.length);
    if (emptyExtraction) processingIssues.push({ code: 'empty_extraction', field: null, severity: 'error', message: 'No reliable invoice fields were extracted. Review the source and reprocess if appropriate.' });
    doc.processingIssues = processingIssues;
    runDocumentValidation(doc);
    doc.status = emptyExtraction ? 'failed' : 'needs_review';
    doc.reviewStatus = doc.validationResults.summary.errors ? 'needs_attention' : 'pending';
    doc.processedAt = new Date().toISOString();
    doc.error = null;
    doc.processingStatus = emptyExtraction ? 'failed' : 'completed';
    doc.processingHistory.push({ status: doc.processingStatus, at: doc.processedAt });
    if (emptyExtraction) doc.error = 'No reliable invoice fields were extracted.';
    doc.processingProgress = { phase: doc.processingStatus, pagesCompleted: content.metadata.pageCount ?? content.pages.length, pagesTotal: content.metadata.pageCount ?? content.pages.length };
  } catch (error) {
    doc.status = 'failed';
    doc.processingStatus = 'failed';
    doc.reviewStatus = 'needs_attention';
    if (documentKind(doc.filename) === 'spreadsheet') doc.extractionError = error.message;
    doc.error = 'Document processing failed. Check that the file is valid and supported.';
    doc.processingHistory.push({ status: 'failed', at: new Date().toISOString() });
    doc.processingProgress = { phase: 'failed', pagesCompleted: doc.processingProgress?.pagesCompleted ?? 0, pagesTotal: doc.processingProgress?.pagesTotal ?? null };
  }
  doc.updatedAt = new Date().toISOString();
  await saveDocument(doc);
}

const jobs = [];
let working = false;
function enqueue(doc) {
  jobs.push(doc);
  void runQueue();
}
async function runQueue() {
  if (working) return;
  working = true;
  try {
    while (jobs.length) {
      const doc = jobs.shift();
      try { await processDocument(doc); }
      catch (error) {
        doc.status = 'failed';
        doc.processingStatus = 'failed';
        doc.reviewStatus = 'needs_attention';
        doc.error = 'Document processing could not be saved. Check the local data directory and reprocess this document.';
        doc.updatedAt = new Date().toISOString();
        doc.processingProgress = { phase: 'failed', pagesCompleted: doc.processingProgress?.pagesCompleted ?? 0, pagesTotal: doc.processingProgress?.pagesTotal ?? null };
        doc.processingHistory ||= [];
        doc.processingHistory.push({ status: 'failed', at: doc.updatedAt, reason: 'persistence_error' });
        try { await saveDocument(doc); } catch (saveError) { console.error('Could not persist failed processing state:', saveError.message); }
      }
    }
  } finally {
    working = false;
    if (jobs.length) void runQueue();
  }
}

function publicDoc(doc) {
  const { storagePath: _storagePath, embedding: _embedding, embeddingHash: _embeddingHash, ...safe } = doc;
  return safe;
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok', queueDepth: jobs.length, llmEnabled: Boolean(process.env.OPENAI_API_KEY) }));
app.get('/api/documents', async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const status = req.query.status;
  const reviewStatus = req.query.reviewStatus;
  const documentType = req.query.documentType;
  const supplierName = typeof req.query.supplierName === 'string' ? req.query.supplierName.trim().toLowerCase() : '';
  const customerName = typeof req.query.customerName === 'string' ? req.query.customerName.trim().toLowerCase() : '';
  const invoiceNumber = typeof req.query.invoiceNumber === 'string' ? req.query.invoiceNumber.trim().toLowerCase() : '';
  const searchMode = req.query.searchMode || 'auto';
  const page = Number(req.query.page ?? 1);
  const limit = Number(req.query.limit ?? 50);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100) return res.status(400).json({ error: 'page must be a positive integer and limit must be from 1 to 100.' });
  if (searchMode !== 'auto' && searchMode !== 'keyword' && searchMode !== 'semantic') return res.status(400).json({ error: 'searchMode must be auto, keyword, or semantic.' });
  if (status && !new Set(['queued', 'processing', 'needs_review', 'reviewed', 'failed']).has(status)) return res.status(400).json({ error: 'Invalid status filter.' });
  if (documentType && !new Set(['pdf', 'spreadsheet', 'image']).has(documentType)) return res.status(400).json({ error: 'Invalid documentType filter.' });
  let docs = allDocuments();
  if (status) docs = docs.filter((doc) => doc.status === status);
  if (reviewStatus) {
    if (!reviewStatuses.has(reviewStatus)) return res.status(400).json({ error: 'Invalid reviewStatus filter.' });
    docs = docs.filter((doc) => (doc.reviewStatus || 'pending') === reviewStatus);
  }
  if (documentType) docs = docs.filter((doc) => doc.documentType === documentType);
  if (supplierName) docs = docs.filter((doc) => (doc.invoices || [doc.invoice || {}]).some((invoice) => String(invoice.supplierName || '').toLowerCase().includes(supplierName)));
  if (customerName) docs = docs.filter((doc) => (doc.invoices || [doc.invoice || {}]).some((invoice) => String(invoice.customerName || '').toLowerCase().includes(customerName)));
  if (invoiceNumber) docs = docs.filter((doc) => (doc.invoices || [doc.invoice || {}]).some((invoice) => String(invoice.invoiceNumber || '').toLowerCase().includes(invoiceNumber)));
  let semanticMode = false;
  if (query) {
    const queryEmbedding = searchMode !== 'keyword' && process.env.OPENAI_API_KEY ? await createEmbedding(query).catch(() => null) : null;
    semanticMode = Boolean(queryEmbedding);
    if (semanticMode) {
      docs = rankSemanticDocuments(docs, queryEmbedding, query).results;
    }
    else {
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      docs = docs.filter((doc) => {
        const invoices = doc.invoices || [doc.invoice || {}];
        const haystack = [doc.filename, doc.documentType, doc.status, doc.processingStatus, doc.reviewStatus, doc.rawText,
          ...invoices.flatMap((invoice) => [invoice.invoiceNumber, invoice.supplierName, invoice.customerName, JSON.stringify(invoice)])]
          .filter(Boolean).join(' ').toLowerCase();
        return terms.every((term) => haystack.includes(term));
      });
    }
  }
  if (!semanticMode) docs = docs.slice().sort((a, b) => String(b.uploadedAt || '').localeCompare(String(a.uploadedAt || '')) || a.id.localeCompare(b.id));
  const total = docs.length;
  const pageDocs = docs.slice((page - 1) * limit, page * limit);
  res.set('X-Total-Count', String(total));
  res.set('X-Page', String(page));
  res.set('X-Page-Size', String(limit));
  const mixedMode = semanticMode && pageDocs.some((item) => item.type === 'keyword');
  res.set('X-Search-Mode', mixedMode ? 'mixed' : semanticMode ? 'semantic' : 'keyword');
  return res.json(pageDocs.map((item) => {
    if (!semanticMode) return publicDoc(item);
    const { doc, score, type } = item;
    return { ...publicDoc(doc), searchMatch: { type, ...(score != null ? { score: Number(score.toFixed(6)) } : {}) } };
  }));
});
app.post('/api/documents', upload.array('files', 20), async (req, res) => {
  if (!req.files?.length) return res.status(400).json({ error: 'Choose at least one supported document.' });
  const created = req.files.map((file) => ({
    id: crypto.randomUUID(), filename: file.originalname, mimeType: file.mimetype,
    documentType: documentKind(file.originalname), size: file.size, storagePath: file.path, status: 'queued', processingStatus: 'queued', reviewStatus: 'pending', uploadedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(), invoice: {}, issues: [], correctionHistory: [], reviewStatusHistory: [], rawText: '', history: [{ at: new Date().toISOString(), action: 'uploaded' }],
  }));
  for (const doc of created) { await saveDocument(doc); enqueue(doc); }
  return res.status(202).json(created.map(publicDoc));
});
app.get('/api/documents/:id', (req, res) => {
  const doc = getDocument(req.params.id);
  return doc ? res.json(publicDoc(doc)) : res.status(404).json({ error: 'Document not found.' });
});
app.get('/api/documents/:id/validation', (req, res) => {
  const doc = getDocument(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found.' });
  if (!doc.validationResults) return res.status(409).json({ error: 'Document has not completed processing.' });
  return res.json(doc.validationResults);
});
app.post('/api/documents/:id/validate', async (req, res) => {
  const doc = getDocument(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found.' });
  if (['queued', 'processing', 'failed'].includes(doc.status)) return res.status(409).json({ error: 'Document must be processed successfully before validation.' });
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return res.status(400).json({ error: 'Validation options must be an object.' });
  const allowedFields = new Set(['invoiceNumber', 'invoiceDate', 'supplierName', 'customerName', 'subtotal', 'tax', 'total', 'currency']);
  const options = {};
  if (req.body.requiredFields != null) {
    if (!Array.isArray(req.body.requiredFields) || req.body.requiredFields.length > allowedFields.size || req.body.requiredFields.some((field) => !allowedFields.has(field))) return res.status(400).json({ error: 'requiredFields contains unsupported invoice fields.' });
    options.requiredFields = [...new Set(req.body.requiredFields)];
  }
  if (req.body.roundingTolerance != null) {
    if (typeof req.body.roundingTolerance !== 'number' || !Number.isFinite(req.body.roundingTolerance) || req.body.roundingTolerance < 0 || req.body.roundingTolerance > 100) return res.status(400).json({ error: 'roundingTolerance must be a number from 0 to 100.' });
    options.roundingTolerance = req.body.roundingTolerance;
  }
  if (Object.keys(req.body).some((field) => !['requiredFields', 'roundingTolerance'].includes(field))) return res.status(400).json({ error: 'Unsupported validation option.' });
  doc.validationRules = options;
  const result = runDocumentValidation(doc, options);
  doc.reviewStatus = result.summary.errors ? 'needs_attention' : (doc.reviewStatus === 'needs_attention' ? 'pending' : doc.reviewStatus || 'pending');
  doc.updatedAt = new Date().toISOString();
  await saveDocument(doc);
  return res.json(result);
});
app.get('/api/documents/:id/history', (req, res) => {
  const doc = getDocument(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found.' });
  return res.json({ documentId: doc.id, correctionHistory: doc.correctionHistory || [], reviewStatusHistory: doc.reviewStatusHistory || [], processingHistory: doc.processingHistory || [] });
});
app.patch('/api/documents/:id/review-status', async (req, res) => {
  const doc = getDocument(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found.' });
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).some((key) => !['reviewStatus', 'overrideReason'].includes(key))) return res.status(400).json({ error: 'Provide a valid review-status request.' });
  const nextStatus = req.body.reviewStatus;
  if (!reviewStatuses.has(nextStatus)) return res.status(400).json({ error: 'reviewStatus must be pending, in_review, reviewed, or needs_attention.' });
  if (['queued', 'processing', 'failed'].includes(doc.status)) return res.status(409).json({ error: 'Only successfully processed documents can enter review.' });
  const errors = (doc.issues || []).filter((issue) => issue.severity === 'error');
  const overrideReason = typeof req.body.overrideReason === 'string' ? req.body.overrideReason.trim() : '';
  if (req.body.overrideReason != null && (typeof req.body.overrideReason !== 'string' || req.body.overrideReason.length > 500)) return res.status(400).json({ error: 'overrideReason must be a string of at most 500 characters.' });
  if (nextStatus === 'reviewed' && errors.length && overrideReason.length < 5) return res.status(409).json({ error: 'Unresolved validation errors block reviewed status. Supply an overrideReason of at least 5 characters to continue.' });
  if (nextStatus === 'reviewed' && !errors.length && overrideReason) return res.status(400).json({ error: 'overrideReason is only accepted when overriding unresolved errors.' });
  const timestamp = new Date().toISOString();
  doc.reviewStatus = nextStatus;
  if (nextStatus === 'reviewed') doc.status = 'reviewed';
  else if (doc.status === 'reviewed') doc.status = 'needs_review';
  doc.reviewStatusHistory ||= [];
  doc.reviewStatusHistory.push({ reviewStatus: nextStatus, timestamp, reviewerId: null, overrideReason: nextStatus === 'reviewed' && errors.length ? overrideReason : null });
  doc.history ||= [];
  doc.history.push({ at: timestamp, action: 'review_status_changed', reviewStatus: nextStatus });
  doc.updatedAt = timestamp;
  await saveDocument(doc);
  return res.json({ documentId: doc.id, reviewStatus: doc.reviewStatus, status: doc.status, validationSummary: doc.validationResults?.summary || validationSummary([]), reviewStatusHistory: doc.reviewStatusHistory });
});
app.patch('/api/documents/:id', async (req, res) => {
  const doc = getDocument(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found.' });
  if (['queued', 'processing', 'failed'].includes(doc.status)) return res.status(409).json({ error: 'Only successfully processed documents can be corrected.' });
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || !req.body.invoice || typeof req.body.invoice !== 'object' || Array.isArray(req.body.invoice)) return res.status(400).json({ error: 'Provide an invoice object.' });
  if (Object.keys(req.body).some((key) => !['invoice', 'invoiceIndex', 'reason'].includes(key))) return res.status(400).json({ error: 'Unsupported correction request field.' });
  doc.invoices ||= [doc.invoice];
  const invoiceIndex = Number.isInteger(req.body.invoiceIndex) ? req.body.invoiceIndex : 0;
  if (invoiceIndex < 0 || invoiceIndex >= doc.invoices.length) return res.status(400).json({ error: 'invoiceIndex is out of range.' });
  if (typeof req.body.reason !== 'undefined' && (typeof req.body.reason !== 'string' || req.body.reason.length > 500)) return res.status(400).json({ error: 'Correction reason must be a string of at most 500 characters.' });
  let updatedInvoice;
  try { updatedInvoice = normalizeCorrection(doc.invoices[invoiceIndex], req.body.invoice); }
  catch (error) { return res.status(400).json({ error: error.message }); }
  const previousInvoice = doc.invoices[invoiceIndex];
  const changes = correctionChanges(previousInvoice, updatedInvoice);
  doc.invoices[invoiceIndex] = updatedInvoice;
  doc.invoice = doc.invoices[0];
  const validation = runDocumentValidation(doc, doc.validationRules || {});
  if (changes.length) {
    const timestamp = new Date().toISOString();
    doc.correctionHistory ||= [];
    for (const change of changes) doc.correctionHistory.push({ ...change, timestamp, reviewerId: null, reason: req.body.reason?.trim() || null });
    doc.history ||= [];
    doc.history.push({ at: timestamp, action: 'manual_correction', invoiceIndex, fields: changes.map((change) => change.field) });
  }
  doc.status = 'needs_review';
  if (validation.summary.errors) doc.reviewStatus = 'needs_attention';
  else if (!doc.reviewStatus || doc.reviewStatus === 'reviewed' || doc.reviewStatus === 'needs_attention') doc.reviewStatus = 'pending';
  doc.updatedAt = new Date().toISOString();
  await saveDocument(doc);
  return res.json(publicDoc(doc));
});
app.post('/api/documents/:id/reprocess', async (req, res) => {
  const doc = getDocument(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found.' });
  if (doc.status === 'processing' || doc.status === 'queued') return res.status(409).json({ error: 'Document is already queued.' });
  doc.history ||= [];
  doc.history.push({ at: new Date().toISOString(), action: 'reprocess_requested' });
  doc.status = 'queued';
  doc.processingStatus = 'queued';
  doc.error = null;
  doc.updatedAt = new Date().toISOString();
  doc.processingHistory ||= [];
  doc.processingHistory.push({ status: 'queued', at: doc.updatedAt, retry: true });
  await saveDocument(doc);
  enqueue(doc);
  return res.status(202).json(publicDoc(doc));
});
app.delete('/api/documents/:id', async (req, res) => {
  const doc = getDocument(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found.' });
  if (['queued', 'processing'].includes(doc.processingStatus || doc.status)) {
    return res.status(409).json({ error: 'Document is queued or processing and cannot be deleted yet.' });
  }
  const storagePath = path.resolve(doc.storagePath);
  const uploadsPath = path.resolve(uploadDir);
  const relativePath = path.relative(uploadsPath, storagePath);
  if (!relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    return res.status(500).json({ error: 'Document storage location is invalid; the document was not deleted.' });
  }
  const stagedPath = path.join(uploadsPath, `.delete-${doc.id}-${crypto.randomUUID()}`);
  let staged = false;
  try {
    await fs.rename(storagePath, stagedPath);
    staged = true;
  } catch (error) {
    if (error.code !== 'ENOENT') return res.status(500).json({ error: 'The source file could not be staged for deletion.' });
  }
  try {
    await removeDocument(doc.id);
  } catch {
    if (staged) await fs.rename(stagedPath, storagePath).catch(() => {});
    return res.status(500).json({ error: 'The document record could not be removed; its source file was restored when possible.' });
  }
  if (staged) {
    try { await fs.unlink(stagedPath); }
    catch {
      try {
        await saveDocument(doc);
        await fs.rename(stagedPath, storagePath);
        return res.status(500).json({ error: 'The source file could not be deleted; the document record was restored.' });
      } catch {
        console.error('Document deletion rollback failed for', doc.id);
        return res.status(500).json({ error: 'Document deletion could not be completed consistently. Check the local data directory.' });
      }
    }
  }
  return res.status(204).end();
});
app.get('/api/documents/:id/source', (req, res) => {
  const doc = getDocument(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found.' });
  return res.sendFile(path.resolve(doc.storagePath));
});
app.get('/api/duplicates', (req, res) => {
  const documentId = req.query.documentId || null;
  if (documentId && !getDocument(documentId)) return res.status(404).json({ error: 'Document not found.' });
  return res.json({ strategy: 'exact or potential matches use supplier identity with invoice number, or a multi-field fallback; amount alone is never sufficient', duplicates: findDuplicateInvoices(allDocuments(), { documentId }) });
});
app.get('/api/comparisons', (req, res) => {
  const documentId = req.query.documentId || null;
  if (documentId && !getDocument(documentId)) return res.status(404).json({ error: 'Document not found.' });
  const results = documentId ? allComparisons().filter((comparison) => comparison.sourceDocuments.some((source) => source.documentId === documentId)) : allComparisons();
  return res.json(results);
});
app.get('/api/comparisons/:id', (req, res) => {
  const comparison = getComparison(req.params.id);
  return comparison ? res.json(comparison) : res.status(404).json({ error: 'Comparison not found.' });
});
app.post('/api/comparisons/pdf-pdf', async (req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).some((key) => !['leftDocumentIds', 'rightDocumentIds', 'roundingTolerance'].includes(key))) return res.status(400).json({ error: 'Provide leftDocumentIds and rightDocumentIds.' });
  const leftIds = documentIdsFrom(req.body.leftDocumentIds, 'leftDocumentIds', 5);
  const rightIds = documentIdsFrom(req.body.rightDocumentIds, 'rightDocumentIds', 5);
  if (new Set([...leftIds, ...rightIds]).size !== leftIds.length + rightIds.length) return res.status(400).json({ error: 'A document cannot appear on both sides of a comparison.' });
  const leftDocuments = readyDocuments(leftIds); const rightDocuments = readyDocuments(rightIds);
  requireDocumentType([...leftDocuments, ...rightDocuments], 'pdf', 'PDF-to-PDF comparison');
  const roundingTolerance = req.body.roundingTolerance;
  if (roundingTolerance != null && (typeof roundingTolerance !== 'number' || !Number.isFinite(roundingTolerance) || roundingTolerance < 0 || roundingTolerance > 100)) return res.status(400).json({ error: 'roundingTolerance must be a number from 0 to 100.' });
  const comparison = createComparison({ type: 'pdf-pdf', leftDocuments, rightDocuments, ...(roundingTolerance != null ? { roundingTolerance } : {}) });
  await saveComparison(comparison);
  return res.status(201).json(comparison);
});
app.post('/api/comparisons/pdf-spreadsheet', async (req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).some((key) => !['pdfDocumentIds', 'spreadsheetDocumentIds', 'roundingTolerance'].includes(key))) return res.status(400).json({ error: 'Provide pdfDocumentIds and spreadsheetDocumentIds.' });
  const pdfIds = documentIdsFrom(req.body.pdfDocumentIds, 'pdfDocumentIds', 5);
  const spreadsheetIds = documentIdsFrom(req.body.spreadsheetDocumentIds, 'spreadsheetDocumentIds', 5);
  if (new Set([...pdfIds, ...spreadsheetIds]).size !== pdfIds.length + spreadsheetIds.length) return res.status(400).json({ error: 'A document cannot appear in both comparison groups.' });
  const pdfDocuments = readyDocuments(pdfIds); const spreadsheetDocuments = readyDocuments(spreadsheetIds);
  requireDocumentType(pdfDocuments, 'pdf', 'PDF source group');
  if (spreadsheetDocuments.some((doc) => documentKind(doc.filename) !== 'spreadsheet')) return res.status(400).json({ error: 'Spreadsheet source group must contain only XLSX, XLS, or CSV documents.' });
  const roundingTolerance = req.body.roundingTolerance;
  if (roundingTolerance != null && (typeof roundingTolerance !== 'number' || !Number.isFinite(roundingTolerance) || roundingTolerance < 0 || roundingTolerance > 100)) return res.status(400).json({ error: 'roundingTolerance must be a number from 0 to 100.' });
  const comparison = createComparison({ type: 'pdf-spreadsheet', leftDocuments: pdfDocuments, rightDocuments: spreadsheetDocuments, ...(roundingTolerance != null ? { roundingTolerance } : {}) });
  await saveComparison(comparison);
  return res.status(201).json(comparison);
});

const dist = path.resolve(__dirname, '../dist');
app.use(express.static(dist));
app.get('*path', (_req, res) => res.sendFile(path.join(dist, 'index.html'), (error) => { if (error) res.status(404).send('Build the frontend with npm run build first.'); }));

app.use((error, _req, res, _next) => {
  const status = Number.isInteger(error.status) ? error.status : error instanceof multer.MulterError ? 400 : 400;
  const message = error instanceof multer.MulterError ? error.message : error.status ? error.message : 'Request failed. Check the request and try again.';
  res.status(status).json({ error: message });
});

await recoverInterruptedDocuments();
app.listen(port, () => console.log(`Document Intelligence running at http://localhost:${port}`));
