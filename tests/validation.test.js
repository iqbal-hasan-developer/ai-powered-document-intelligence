import test from 'node:test';
import assert from 'node:assert/strict';
import { validateInvoice } from '../server/validation.js';

const complete = () => ({ invoiceNumber: 'INV-100', invoiceDate: '2026-12-18', supplierName: 'Northwind Supply', customerName: 'Harbor Office', subtotal: '20.00', tax: '2.00', total: '22.00', currency: 'USD', lineItems: [{ description: 'Paper', quantity: '2', unitPrice: '10.00', amount: '20.00', source: { sheet: 'Invoices', row: 7 } }], source: { kind: 'spreadsheet', sheet: 'Invoices', rows: [7] } });

test('accepts a complete valid invoice and returns provenance-rich validation results', () => {
  const results = validateInvoice(complete(), [], 'doc-valid');
  assert.equal(results.filter((item) => item.severity === 'error').length, 0);
  const lineResult = results.find((item) => item.field === 'lineItems.0.amount');
  assert.equal(lineResult, undefined);
  assert(results.every((item) => 'ruleId' in item && 'expectedValue' in item && 'actualValue' in item && 'explanation' in item && 'sourceDocumentId' in item));
  assert.equal(results.find((item) => item.ruleId === 'missing_currency'), undefined);
});

test('reports configurable missing required fields without assuming customer is always mandatory', () => {
  const results = validateInvoice({ invoiceDate: '2026-12-18' }, [], 'doc-missing');
  for (const field of ['invoiceNumber', 'supplierName', 'total']) assert(results.some((item) => item.ruleId === 'missing_required_field' && item.field === field && item.severity === 'error'));
  assert(results.some((item) => item.field === 'customerName' && item.severity === 'warning'));
  const optional = validateInvoice({ invoiceNumber: 'I-1', supplierName: 'Acme', total: '1.00' }, [], 'doc-optional', { requiredFields: ['invoiceNumber'] });
  assert(!optional.some((item) => item.ruleId === 'missing_required_field' && item.field === 'supplierName'));
});

test('detects invalid dates, invalid numbers, and negative amounts', () => {
  const results = validateInvoice({ invoiceNumber: 'I-2', supplierName: 'Acme', invoiceDate: '2026-02-30', subtotal: 'bad', tax: '-1.00', total: '0.00', currency: 'USD' });
  assert(results.some((item) => item.ruleId === 'invalid_invoice_date' && item.severity === 'error'));
  assert(results.some((item) => item.ruleId === 'invalid_numeric_value' && item.field === 'subtotal'));
  assert(results.some((item) => item.ruleId === 'negative_financial_amount' && item.field === 'tax' && item.severity === 'warning'));
});

test('reconciles subtotal, tax, total, adjustments, and tax components', () => {
  const invoice = complete();
  invoice.lineItems[0].amount = '100.00'; invoice.lineItems[0].quantity = '10'; invoice.lineItems[0].unitPrice = '10.00';
  invoice.discount = '10.00'; invoice.additionalCharges = '5.00'; invoice.subtotal = '95.00'; invoice.tax = '10.00'; invoice.total = '105.00'; invoice.taxes = [{ name: 'VAT', amount: '4.00' }, { name: 'City tax', amount: '6.00' }];
  const valid = validateInvoice(invoice);
  assert(!valid.some((item) => item.ruleId === 'subtotal_reconciliation_mismatch' || item.ruleId === 'invoice_total_mismatch' || item.ruleId === 'tax_breakdown_mismatch'));
  invoice.subtotal = '90.00'; invoice.total = '106.00'; invoice.taxes[1].amount = '7.00';
  const invalid = validateInvoice(invoice);
  assert(invalid.some((item) => item.code === 'line_items_mismatch'));
  assert(invalid.some((item) => item.code === 'amount_mismatch'));
  assert(invalid.some((item) => item.ruleId === 'tax_breakdown_mismatch'));
});

test('accounts for other scoped adjustments and reports incomplete reconciliation when scope is unknown', () => {
  const invoice = complete();
  invoice.lineItems[0].amount = '100.00'; invoice.lineItems[0].quantity = '10'; invoice.lineItems[0].unitPrice = '10.00';
  invoice.subtotal = '105.00'; invoice.tax = '5.00'; invoice.total = '112.00';
  invoice.otherAdjustments = [{ description: 'Shipping', amount: '5.00', scope: 'subtotal' }, { description: 'Rounding', amount: '2.00', scope: 'total' }];
  const completeResults = validateInvoice(invoice);
  assert(!completeResults.some((item) => ['subtotal_reconciliation_mismatch', 'invoice_total_mismatch'].includes(item.ruleId)));
  invoice.otherAdjustments[1].scope = null;
  invoice.total = '115.00';
  const incomplete = validateInvoice(invoice);
  assert(incomplete.some((item) => item.ruleId === 'adjustment_reconciliation_incomplete' && item.severity === 'info'));
  assert(incomplete.some((item) => item.ruleId === 'total_reconciliation_incomplete'));
  assert(!incomplete.some((item) => item.ruleId === 'invoice_total_mismatch'));
});

test('checks line-item arithmetic with configurable rounding and flags incomplete data as information', () => {
  const invoice = complete();
  invoice.lineItems[0].amount = '19.99';
  assert(!validateInvoice(invoice).some((item) => item.ruleId === 'line_item_calculation_mismatch'));
  const strict = validateInvoice(invoice, [], null, { roundingTolerance: 0.001 });
  assert(strict.some((item) => item.ruleId === 'line_item_calculation_mismatch'));
  invoice.lineItems = [{ description: 'Unpriced item', quantity: '1', unitPrice: null, amount: null, source: { page: 2 } }];
  const incomplete = validateInvoice(invoice, [], 'doc-page');
  const finding = incomplete.find((item) => item.ruleId === 'line_item_amount_missing');
  assert.equal(finding.severity, 'info');
  assert.equal(finding.sourceDocumentId, 'doc-page');
  assert.deepEqual(finding.source, { page: 2 });
});

test('uses currency minor-unit precision for default rounding tolerance', () => {
  const invoice = complete(); invoice.currency = 'JPY'; invoice.lineItems[0].quantity = '1'; invoice.lineItems[0].unitPrice = '100'; invoice.lineItems[0].amount = '100.40';
  assert(!validateInvoice(invoice).some((item) => item.ruleId === 'line_item_calculation_mismatch'));
  invoice.lineItems[0].amount = '100.60';
  assert(validateInvoice(invoice).some((item) => item.ruleId === 'line_item_calculation_mismatch'));
});

test('does not mutate invoice data and does not assume missing financial values are zero', () => {
  const invoice = { invoiceNumber: 'I-3', supplierName: 'Acme', total: '10.00', currency: 'USD' };
  const before = JSON.stringify(invoice);
  const results = validateInvoice(invoice, [], 'doc-incomplete');
  assert.equal(JSON.stringify(invoice), before);
  assert(results.some((item) => item.ruleId === 'total_reconciliation_incomplete' && item.severity === 'info'));
  assert(!results.some((item) => item.ruleId === 'invoice_total_mismatch'));
});

test('cross-document validation requires same invoice number and compatible supplier identity', () => {
  const current = complete();
  const unrelated = { id: 'other', filename: 'other.pdf', invoice: { ...complete(), supplierName: 'Supplier B', total: '999.00' } };
  const findings = validateInvoice(current, [unrelated], 'current');
  assert.equal(findings.some((item) => item.ruleId === 'cross_document_conflict'), false);

  const sameSupplier = { id: 'same', filename: 'same.pdf', invoice: { ...complete(), supplierName: 'northwind   supply', total: '23.00' } };
  const genuine = validateInvoice(current, [sameSupplier], 'current');
  assert(genuine.some((item) => item.ruleId === 'cross_document_conflict' && item.field === 'total' && item.relatedDocumentIds[0] === 'same'));
});

test('missing supplier identity produces an informational note instead of field-level conflicts', () => {
  const current = complete();
  const uncertain = { id: 'other', filename: 'other.pdf', invoice: { ...complete(), supplierName: null, total: '999.00' } };
  const findings = validateInvoice(current, [uncertain], 'current');
  assert(findings.some((item) => item.ruleId === 'cross_document_identity_uncertain' && item.severity === 'info'));
  assert.equal(findings.some((item) => item.ruleId === 'cross_document_conflict'), false);
});
