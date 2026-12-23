import test from 'node:test';
import assert from 'node:assert/strict';
import { extractInvoice, extractWithLLM, normalizeInvoice } from '../server/extract.js';

test('normalizes dates, amounts, currency, and nullable line-item fields without filling values', () => {
  const invoice = extractInvoice(`Invoice Number: N-100\nDate: 12/18/2026\nSupplier: Northwind\nSubtotal: $1,234.50\nTax: 100.00\nTotal: 1,334.50\nCurrency: usd\nDescription  Qty  Unit Price  Amount\nPaper A4  2  12.50  25.00\nUnpriced item  1`);
  assert.equal(invoice.invoiceDate, '2026-12-18');
  assert.equal(invoice.subtotal, '1234.50');
  assert.equal(invoice.currency, 'USD');
  assert.equal(invoice.lineItems[0].description, 'Paper A4');
  assert.equal(invoice.lineItems[0].quantity, '2');
  assert.equal(invoice.lineItems[0].unitPrice, '12.50');
  assert.equal(invoice.lineItems[0].amount, '25.00');
  assert.equal(invoice.total, '1334.50');
});

test('normalizes partial model objects to the same nullable invoice shape', () => {
  const invoice = normalizeInvoice({ invoiceNumber: 'X-1', lineItems: [{ description: 'Paper' }], uncertainFields: ['total'] });
  assert.equal(invoice.invoiceDate, null);
  assert.deepEqual(invoice.lineItems[0], { description: 'Paper', quantity: null, unitPrice: null, amount: null });
  assert.deepEqual(invoice.uncertainFields, ['total']);
});

test('does not call OpenAI when no key is configured', async () => {
  const previous = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  let called = false;
  try {
    const result = await extractWithLLM('Invoice No: LOCAL-1', { fetchImpl: async () => { called = true; throw new Error('must not call'); } });
    assert.equal(result.method, 'rules');
    assert.equal(result.data.invoiceNumber, 'LOCAL-1');
    assert.equal(called, false);
  } finally { if (previous !== undefined) process.env.OPENAI_API_KEY = previous; }
});

test('validates model JSON and records uncertain fields without numeric confidence', async () => {
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-only';
  try {
    const result = await extractWithLLM('source', { fetchImpl: async (_url, options) => {
      assert.equal(options.method, 'POST');
      assert.match(options.headers.Authorization, /^Bearer test-only$/);
      const request = JSON.parse(options.body);
      assert.equal(request.response_format.type, 'json_schema');
      assert.equal(request.response_format.json_schema.strict, true);
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ invoiceNumber: null, total: '10.00', lineItems: [{ description: 'Box' }], uncertainFields: ['total'] }) } }] }) };
    } });
    assert.equal(result.method, 'llm');
    assert.equal(result.data.invoiceNumber, null);
    assert.deepEqual(result.data.uncertainFields, ['total']);
    assert.equal(result.data.lineItems[0].unitPrice, null);
  } finally { if (previous === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous; }
});

test('reports invalid model JSON and provider errors', async () => {
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-only';
  try {
    await assert.rejects(extractWithLLM('source', { fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '{broken' } }] }) }) }), /JSON|Unexpected/i);
    await assert.rejects(extractWithLLM('source', { fetchImpl: async () => ({ ok: false, status: 503 }) }), /503/);
  } finally { if (previous === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous; }
});

test('aborts a stalled model request at its timeout', async () => {
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-only';
  try {
    const fetchImpl = (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    await assert.rejects(extractWithLLM('source', { fetchImpl, timeoutMs: 10 }), /timed out/);
  } finally { if (previous === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous; }
});
