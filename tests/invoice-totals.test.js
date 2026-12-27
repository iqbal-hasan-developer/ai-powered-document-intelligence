import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { extractInvoice, mergePageInvoices } from '../server/extract.js';
import { validateInvoice } from '../server/validation.js';

test('extracts the total printed in each stored invoice layout', async () => {
  for (const [name, total] of [['northwind', '111.45'], ['filedone', '17348.36'], ['fynepdf', '7168.78']]) {
    const text = await fs.readFile(new URL(`./fixtures/${name}-entities.txt`, import.meta.url), 'utf8');
    const invoice = mergePageInvoices([{ page: 1, text }]);
    assert.equal(invoice.total, total, name);
    assert.deepEqual(invoice.source.pages, [1]);
    if (name === 'northwind') assert.match(text, /^Total \(USD\) 111\.45$/m);
  }
});

test('distinguishes totals from subtotals, taxes and outstanding balances', () => {
  assert.equal(extractInvoice('Subtotal 100.00\nTax 20.00').total, null);
  assert.equal(extractInvoice('Subtotal 100.00\nTax 20.00\nInvoice Total (EUR)\n120,00').total, '120.00');
  assert.equal(extractInvoice('Grand Total: USD 1,200.50\nBalance Due: USD 200.50').total, '1200.50');
  assert.equal(extractInvoice('Balance Due: 200.50\nPayment received').total, null);
  assert.equal(extractInvoice('Amount Due: ₹1,200.50').total, '1200.50');
});

test('flags conflicting totals, including across pages, for review', () => {
  const invoice = mergePageInvoices([
    { page: 1, text: 'Supplier: Acme Ltd\nInvoice number: A-1\nTotal: 100.00' },
    { page: 2, text: 'Grand Total: 120.00' },
  ]);
  assert.equal(invoice.total, null);
  assert(invoice.uncertainFields.includes('total'));
  assert(validateInvoice(invoice).some((issue) => issue.ruleId === 'uncertain_extraction' && issue.field === 'total'));
  const samePage = extractInvoice('Total: 100.00\nInvoice Total: 120.00');
  assert.equal(samePage.total, null);
  assert(samePage.uncertainFields.includes('total'));
});
