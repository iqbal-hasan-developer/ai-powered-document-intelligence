import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmbedding, cosineSimilarity, embedDocument, embeddingChunksForDocument, rankSemanticDocuments } from '../server/search.js';

const response = (status, payload) => ({ ok: status >= 200 && status < 300, status, json: async () => payload });

test('accepts finite embedding vectors and rejects a missing provider key', async () => {
  const vector = await createEmbedding('invoice query', {
    apiKey: 'test-key',
    fetchImpl: async (_url, options) => {
      assert.equal(options.headers.Authorization, 'Bearer test-key');
      return response(200, { data: [{ embedding: [1, 0.25, -0.5] }] });
    },
  });
  assert.deepEqual(vector, [1, 0.25, -0.5]);
  await assert.rejects(createEmbedding('query', { apiKey: '' }), /not configured/);
});

test('reports provider HTTP failures and malformed embedding responses', async () => {
  await assert.rejects(createEmbedding('query', { apiKey: 'test', fetchImpl: async () => response(503, {}) }), /503/);
  for (const payload of [{}, { data: [] }, { data: [{ embedding: [] }] }, { data: [{ embedding: [1, NaN] }] }, { data: [{ embedding: '1,0' }] }]) {
    await assert.rejects(createEmbedding('query', { apiKey: 'test', fetchImpl: async () => response(200, payload) }), /invalid vector/);
  }
});

test('cosine similarity validates dimensions and semantic results rank by actual similarity', () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([1, 0], [1, 0, 0]), 0);
  const docs = [
    { id: 'low', embedding: [0, 1] },
    { id: 'high', embedding: [1, 0] },
    { id: 'mid', embedding: [0.8, 0.6] },
    { id: 'missing', filename: 'invoice-notes.txt', rawText: 'invoice source' },
    { id: 'bad-dimension', filename: 'invoice archive', embedding: [1, 0, 0] },
  ];
  const ranked = rankSemanticDocuments(docs, [1, 0], 'invoice');
  assert.deepEqual(ranked.results.map((item) => item.doc.id), ['high', 'mid', 'bad-dimension', 'missing']);
  assert.equal(ranked.mode, 'mixed');
  assert.equal(ranked.results[0].score, 1);
  assert.equal(ranked.results[1].score, 0.8);
  assert.equal(ranked.results[2].type, 'keyword');
  assert.equal('score' in ranked.results[2] && ranked.results[2].score != null, false);
});

test('missing query embeddings use keyword results without semantic scores', () => {
  const docs = [
    { id: 'match', filename: 'invoice-42.pdf', status: 'completed' },
    { id: 'miss', filename: 'receipt.pdf', rawText: 'unrelated' },
  ];
  const result = rankSemanticDocuments(docs, null, 'invoice');
  assert.equal(result.mode, 'keyword');
  assert.deepEqual(result.results.map((item) => item.doc.id), ['match']);
  assert.equal(result.results[0].score, null);
});

test('spreadsheet document embeddings include all extracted sheets, row provenance, and avoid duplicate calls', async () => {
  const doc = {
    filename: 'multi-sheet.xlsx',
    rawText: 'Sheet: January\nInvoice Number | Total\nJAN-4 | 125.00\nSheet: February\nInvoice Number | Total\nFEB-8 | 240.00',
    invoices: [
      { invoiceNumber: 'JAN-4', total: '125.00', source: { sheet: 'January', rows: [2] }, lineItems: [] },
      { invoiceNumber: 'FEB-8', total: '240.00', source: { sheet: 'February', rows: [2] }, lineItems: [] },
    ],
  };
  const input = [...embeddingChunksForDocument(doc)].join('\n');
  for (const expected of ['January', 'February', 'JAN-4', 'FEB-8', '"rows":[2]']) assert.ok(input.includes(expected));
  let calls = 0;
  const sent = [];
  const generator = async (value) => { calls += 1; sent.push(value); return [0.25, 0.75]; };
  assert.equal(await embedDocument(doc, generator), true);
  assert(sent.every((value) => value.length <= 18_000));
  assert(sent.some((value) => value.includes('February') && value.includes('FEB-8')));
  assert.deepEqual(doc.embedding, [0.25, 0.75]);
  assert.match(doc.embeddingHash, /^[a-f0-9]{64}$/);
  const initialCalls = calls;
  assert.equal(await embedDocument(doc, generator), true);
  assert.equal(calls, initialCalls);
  doc.rawText += '\nUpdated row';
  await embedDocument(doc, async () => { calls += 1; return [0.75, 0.25]; });
  assert(calls > initialCalls);
});

test('embedding failures are not stored as vectors and documents without content are not sent', async () => {
  const doc = { filename: 'empty.csv', rawText: '', invoices: [] };
  assert.equal(await embedDocument(doc, async () => { assert.fail('empty document must not call provider'); }), false);
  assert.equal(doc.embedding, null);
  const provenanceOnly = { filename: 'empty-sheet.xlsx', rawText: '', invoices: [{ invoiceNumber: null, total: null, source: { sheet: 'Blank', rows: [1] }, lineItems: [] }] };
  assert.equal(await embedDocument(provenanceOnly, async () => { assert.fail('provenance without content must not call provider'); }), false);
  const populated = { filename: 'source.csv', rawText: 'Invoice: S-1', invoices: [] };
  await assert.rejects(embedDocument(populated, async () => { throw new Error('provider unavailable'); }), /provider unavailable/);
  assert.equal(populated.embedding, null);
});

test('large raw spreadsheet text cannot evict structured invoice, line-item, or sheet-row provenance chunks', async () => {
  const doc = {
    id: 'large-sheet-doc',
    filename: 'large-multisheet.xlsx',
    rawText: `--- Sheet North ---\nRow 7: ${'raw filler '.repeat(2400)}\n--- Sheet South ---\nRow 19: ${'other filler '.repeat(2400)}`,
    invoices: [{
      invoiceNumber: 'INV-STRUCTURED-999', invoiceDate: '2026-12-24', supplierName: 'Cedar Supply', customerName: 'Harbor Office',
      currency: 'USD', subtotal: '91.00', tax: '9.00', total: '100.00',
      source: { kind: 'spreadsheet', sheet: 'North', headerRow: 2, rows: [7] },
      lineItems: [{ description: 'Essential structured widget', quantity: '4', unitPrice: '22.75', amount: '91.00', source: { sheet: 'North', row: 7 } }],
    }],
  };
  const chunks = [...embeddingChunksForDocument(doc)];
  assert(chunks.length > 2);
  assert(chunks.every((chunk) => chunk.length <= 18_000));
  assert(chunks.some((chunk) => chunk.includes('INV-STRUCTURED-999') && chunk.includes('2026-12-24') && chunk.includes('Cedar Supply') && chunk.includes('Harbor Office') && chunk.includes('USD') && chunk.includes('91.00') && chunk.includes('9.00') && chunk.includes('100.00')));
  assert(chunks.some((chunk) => chunk.includes('sheet":"North"') && chunk.includes('rows":[7]')));
  assert(chunks.some((chunk) => chunk.includes('Essential structured widget') && chunk.includes('quantity') && chunk.includes('unitPrice') && chunk.includes('amount') && chunk.includes('row":7')));
  assert(chunks.some((chunk) => chunk.includes('sheet=North') && chunk.includes('row 7:')));
  assert(chunks.some((chunk) => chunk.includes('sheet=South') && chunk.includes('row 19:')));
  const sent = [];
  const largeDoc = { ...doc };
  await embedDocument(largeDoc, async (input) => { sent.push(input); return [1, 0]; });
  assert.deepEqual(sent, chunks);
  assert.equal(largeDoc.embeddingHash.length, 64);
  assert.deepEqual(largeDoc.embedding, [1, 0]);
});

test('a failed later embedding chunk clears a previous vector instead of keeping incomplete content', async () => {
  const doc = {
    id: 'provider-error', filename: 'large.csv', rawText: `${'row text '.repeat(2500)}`,
    invoices: [{ invoiceNumber: 'SAFE-1', total: '30.00', source: { kind: 'spreadsheet', sheet: 'Invoices', rows: [4] } }],
    embedding: [1, 0], embeddingHash: 'previous',
  };
  let calls = 0;
  await assert.rejects(embedDocument(doc, async () => {
    calls += 1;
    if (calls === 2) throw new Error('provider unavailable');
    return [0, 1];
  }), /provider unavailable/);
  assert(calls > 1);
  assert.equal(doc.embedding, null);
  assert.equal(doc.embeddingHash, null);
});
