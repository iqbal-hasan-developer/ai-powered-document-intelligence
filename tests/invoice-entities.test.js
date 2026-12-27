import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { extractInvoice, mergePageInvoices } from '../server/extract.js';

const fixture = (name) => fs.readFile(new URL(`./fixtures/${name}-entities.txt`, import.meta.url), 'utf8');

test('recognizes the three stored invoice layouts without swapping parties', async () => {
  for (const [name, supplier, customer, number, count] of [
    ['filedone', 'Larkfield Stationers', 'Example Traders', 'INV-2026-0142', 6],
    ['fynepdf', 'Sample Company Ltd', 'Example Client Inc', 'SAMPLE-0042', 7],
    ['northwind', 'Northwind Fixtures Ltd', 'Example Customer', 'INV-2026-0042', 4],
  ]) {
    const invoice = mergePageInvoices([{ page: 1, text: await fixture(name) }]);
    assert.equal(invoice.supplierName, supplier, name);
    assert.equal(invoice.customerName, customer, name);
    assert.equal(invoice.invoiceNumber, number, name);
    assert.equal(invoice.lineItems.length, count, name);
    assert.deepEqual(invoice.source.pages, [1]);
    if (name === 'filedone') {
      assert.equal(invoice.invoiceDate, '2026-09-18');
      assert.equal(invoice.currency, 'INR');
      assert.deepEqual([invoice.subtotal, invoice.tax, invoice.total], ['14702.00', '2646.36', '17348.36']);
      assert.deepEqual(invoice.lineItems.map((line) => [line.quantity, line.unitPrice, line.amount]), [
        ['20', '285.00', '5700.00'], ['4', '420.00', '1680.00'], ['3', '899.00', '2697.00'],
        ['6', '160.00', '960.00'], ['5', '349.00', '1745.00'], ['8', '240.00', '1920.00'],
      ]);
    }
  }
});

test('recognizes explicit supplier and customer label variations', () => {
  for (const label of ['Supplier', 'Seller', 'Vendor', 'From', 'Issued by', 'Sold by', 'Merchant']) {
    assert.equal(extractInvoice(`${label}: Acme Trading\nBuyer: Harbor Goods`).supplierName, 'Acme Trading', label);
  }
  for (const label of ['Customer', 'Buyer', 'Bill to', 'Billed to', 'Invoice to', 'Sold to', 'Purchaser', 'Client']) {
    assert.equal(extractInvoice(`Seller: Acme Trading\n${label}: Harbor Goods`).customerName, 'Harbor Goods', label);
    assert.equal(extractInvoice(`Seller: Acme Trading\n${label.toUpperCase()}\nHarbor Goods\nAttn: Alex Smith`).customerName, 'Harbor Goods', label);
  }
});

test('does not use shipping, banking, contacts or footer names as invoice parties', () => {
  const invoice = extractInvoice('INVOICE\nShip to: Warehouse Ltd\nContact: Alex Smith\nPayment details\nFrom: Bank of Example\nCustomer: Payment Processor\nFooter: Tax Authority');
  assert.equal(invoice.supplierName, null);
  assert.equal(invoice.customerName, null);
  const ambiguous = extractInvoice('Supplier: Acme Ltd\nSeller: Other Ltd\nBuyer: Buyer One\nCustomer: Buyer Two');
  assert.equal(ambiguous.supplierName, null);
  assert.equal(ambiguous.customerName, null);
  assert.equal(extractInvoice('Supplier:\nInvoice number: X-1\nBill to:\nShip to: Warehouse Ltd').supplierName, null);
  assert.equal(extractInvoice('Supplier:\nInvoice number: X-1\nBill to:\nShip to: Warehouse Ltd').customerName, null);
  assert.equal(extractInvoice('INVOICE\nUnidentified Person\nPayment\nSupplier: Bank Ltd').supplierName, null);
  assert.equal(extractInvoice('Supplier: Acme Ltd\nCustomer: Acme Ltd').supplierName, null);
  assert.equal(extractInvoice('From: Alex Smith\nContact: Alex Smith\nFooter: sample\nSeller: Other Ltd').supplierName, null);
  assert.equal(extractInvoice('INVOICE\nBank of Example Ltd\nBill to: Harbor Goods').supplierName, null);
});
