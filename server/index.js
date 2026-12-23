import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allDocuments, getDocument, removeDocument, saveDocument, uploadDir } from './store.js';
import { extractWithLLM, isSupported, normalizeInvoice, readDocument } from './extract.js';
import { validateInvoice } from './validation.js';

const app = express();
const port = Number(process.env.PORT || 3000);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
app.use(express.json({ limit: '1mb' }));

const upload = multer({
  dest: uploadDir,
  limits: { fileSize: 20 * 1024 * 1024, files: 20 },
  fileFilter: (_req, file, callback) => callback(isSupported(file.originalname) ? null : new Error('Unsupported file type.'), isSupported(file.originalname)),
});

async function processDocument(doc) {
  doc.status = 'processing';
  doc.updatedAt = new Date().toISOString();
  await saveDocument(doc);
  try {
    const content = await readDocument({ path: doc.storagePath, originalname: doc.filename });
    const text = typeof content === 'string' ? content : content.text;
    const result = await extractWithLLM(text, typeof content === 'string' ? [] : content.rows);
    doc.rawText = text;
    doc.invoice = result.data;
    doc.extractionMethod = result.method;
    if (process.env.OPENAI_API_KEY) {
      try { doc.embedding = await createEmbedding(`${doc.filename}\n${text}`); }
      catch (error) { doc.embedding = null; console.warn(`Embedding skipped for ${doc.filename}: ${error.message}`); }
    }
    doc.issues = validateInvoice(doc.invoice, allDocuments(), doc.id);
    if (text.trim().length < 20) doc.issues.push({ code: 'low_text_extraction', field: null, severity: 'warning', message: 'Very little text was extracted. Check the source image quality and review all fields.' });
    doc.status = 'needs_review';
    doc.processedAt = new Date().toISOString();
    doc.error = null;
  } catch (error) {
    doc.status = 'failed';
    doc.error = error.message;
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
  while (jobs.length) await processDocument(jobs.shift());
  working = false;
}

function publicDoc(doc) {
  const { storagePath: _storagePath, embedding: _embedding, ...safe } = doc;
  return safe;
}

async function createEmbedding(text) {
  const response = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small', input: text.slice(0, 18000) }),
  });
  if (!response.ok) throw new Error(`Embedding request failed (${response.status})`);
  return (await response.json()).data[0].embedding;
}

function cosine(left, right) {
  let dot = 0; let a = 0; let b = 0;
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) { dot += left[i] * right[i]; a += left[i] ** 2; b += right[i] ** 2; }
  return a && b ? dot / (Math.sqrt(a) * Math.sqrt(b)) : 0;
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok', queueDepth: jobs.length, llmEnabled: Boolean(process.env.OPENAI_API_KEY) }));
app.get('/api/documents', async (req, res) => {
  const query = (req.query.q || '').trim().toLowerCase();
  const status = req.query.status;
  let docs = allDocuments();
  if (status) docs = docs.filter((doc) => doc.status === status);
  if (query) {
    const queryEmbedding = process.env.OPENAI_API_KEY ? await createEmbedding(query).catch(() => null) : null;
    if (queryEmbedding) {
      docs = docs.map((doc) => ({ doc, score: doc.embedding ? cosine(queryEmbedding, doc.embedding) : 0 }))
        .filter((item) => item.score > 0.2)
        .sort((a, b) => b.score - a.score)
        .map((item) => item.doc);
    } else {
      const terms = query.split(/\s+/).filter(Boolean);
      docs = docs.filter((doc) => {
        const haystack = `${doc.filename} ${JSON.stringify(doc.invoice || {})} ${doc.rawText || ''}`.toLowerCase();
        return terms.every((term) => haystack.includes(term));
      });
    }
  }
  res.json(docs.map(publicDoc));
});
app.post('/api/documents', upload.array('files', 20), async (req, res) => {
  if (!req.files?.length) return res.status(400).json({ error: 'Choose at least one supported document.' });
  const created = req.files.map((file) => ({
    id: crypto.randomUUID(), filename: file.originalname, mimeType: file.mimetype,
    size: file.size, storagePath: file.path, status: 'queued', uploadedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(), invoice: {}, issues: [], rawText: '', history: [{ at: new Date().toISOString(), action: 'uploaded' }],
  }));
  for (const doc of created) { await saveDocument(doc); enqueue(doc); }
  return res.status(202).json(created.map(publicDoc));
});
app.get('/api/documents/:id', (req, res) => {
  const doc = getDocument(req.params.id);
  return doc ? res.json(publicDoc(doc)) : res.status(404).json({ error: 'Document not found.' });
});
app.patch('/api/documents/:id', async (req, res) => {
  const doc = getDocument(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found.' });
  if (!req.body.invoice || typeof req.body.invoice !== 'object') return res.status(400).json({ error: 'Provide an invoice object.' });
  doc.invoice = { ...doc.invoice, ...normalizeInvoice({ ...doc.invoice, ...req.body.invoice }) };
  doc.issues = validateInvoice(doc.invoice, allDocuments(), doc.id);
  doc.status = doc.issues.some((issue) => issue.severity === 'error') ? 'needs_review' : 'reviewed';
  doc.updatedAt = new Date().toISOString();
  doc.history ||= [];
  doc.history.push({ at: doc.updatedAt, action: 'manual_correction' });
  await saveDocument(doc);
  return res.json(publicDoc(doc));
});
app.post('/api/documents/:id/reprocess', (req, res) => {
  const doc = getDocument(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found.' });
  if (doc.status === 'processing' || doc.status === 'queued') return res.status(409).json({ error: 'Document is already queued.' });
  doc.history ||= [];
  doc.history.push({ at: new Date().toISOString(), action: 'reprocess_requested' });
  doc.status = 'queued';
  enqueue(doc);
  return res.status(202).json(publicDoc(doc));
});
app.delete('/api/documents/:id', async (req, res) => {
  const doc = getDocument(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found.' });
  await removeDocument(doc.id);
  await fs.unlink(doc.storagePath).catch(() => {});
  return res.status(204).end();
});
app.get('/api/documents/:id/source', (req, res) => {
  const doc = getDocument(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found.' });
  return res.sendFile(path.resolve(doc.storagePath));
});

const dist = path.resolve(__dirname, '../dist');
app.use(express.static(dist));
app.get('*path', (_req, res) => res.sendFile(path.join(dist, 'index.html'), (error) => { if (error) res.status(404).send('Build the frontend with npm run build first.'); }));

app.use((error, _req, res, _next) => {
  const status = error instanceof multer.MulterError ? 400 : 400;
  res.status(status).json({ error: error.message || 'Request failed.' });
});

app.listen(port, () => console.log(`Document Intelligence running at http://localhost:${port}`));
