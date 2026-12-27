import test from 'node:test';
import assert from 'node:assert/strict';
import { correctionChanges, normalizeCorrection, reviewStatuses, validationSummary } from '../server/review.js';

test('records field-level correction changes without losing previous values', () => {
  const previous = { invoiceNumber: 'I-1', total: '10.00', lineItems: [{ description: 'Paper', amount: '10.00', quantity: null, unitPrice: null }] };
  const updated = normalizeCorrection(previous, { total: '11.00', lineItems: [{ description: 'Paper', amount: '11.00', quantity: null, unitPrice: null }] });
  const changes = correctionChanges(previous, updated);
  assert.equal(changes.find((item) => item.field === 'total').previousValue, '10.00');
  assert.equal(changes.find((item) => item.field === 'lineItems.0.amount').previousValue, '10.00');
  assert.equal(changes.find((item) => item.field === 'lineItems.0.amount').updatedValue, '11.00');
});

test('rejects unsupported correction fields and malformed line items', () => {
  assert.throws(() => normalizeCorrection({}, { source: { page: 999 } }), /Unsupported invoice field/);
  assert.throws(() => normalizeCorrection({}, { lineItems: [{ description: 'Paper', source: { row: 1 } }] }), /provenance is read-only/);
  assert.throws(() => normalizeCorrection({}, { lineItems: [{ description: 'Paper', source: { row: 1 }, hidden: true }] }), /only update/);
  assert.throws(() => normalizeCorrection({}, { lineItems: 'not-array' }), /must be an array/);
});

test('allows an unchanged line-item source reference but blocks edits to provenance', () => {
  const source = { sheet: 'Lines', row: 8 };
  const current = { lineItems: [{ description: 'Paper', quantity: '1', unitPrice: '5.00', amount: '5.00', source }] };
  const corrected = normalizeCorrection(current, { lineItems: [{ description: 'Paper', quantity: '2', unitPrice: '5.00', amount: '10.00', source }] });
  assert.deepEqual(corrected.lineItems[0].source, source);
  assert.throws(() => normalizeCorrection(current, { lineItems: [{ description: 'Paper', source: { sheet: 'Other', row: 1 } }] }), /provenance is read-only/);
});

test('preserves source provenance for each editable line-item field when source is omitted', () => {
  const source = { kind: 'spreadsheet', sheet: 'Invoices', row: 8 };
  const currentLine = { description: 'Paper', quantity: '1', unitPrice: '5.00', amount: '5.00', source };
  const current = { lineItems: [currentLine] };
  const edits = [
    ['description', 'Card stock'], ['quantity', '2'], ['unitPrice', '6.00'], ['amount', '12.00'],
  ];
  for (const [field, updatedValue] of edits) {
    const corrected = normalizeCorrection(current, { lineItems: [{ ...currentLine, [field]: updatedValue }] });
    assert.deepEqual(corrected.lineItems[0].source, source, `${field} edit should preserve source`);
    const change = correctionChanges(current, corrected).find((item) => item.field === `lineItems.0.${field}`);
    assert.equal(change.previousValue, currentLine[field]);
    assert.equal(change.updatedValue, updatedValue);
  }
});

test('empty source properties cannot erase provenance and new lines receive no fabricated source', () => {
  const source = { kind: 'pdf', page: 3 };
  const current = { lineItems: [{ description: 'Paper', quantity: '1', unitPrice: '5', amount: '5', source }] };
  for (const emptySource of [null, {}, '']) {
    const corrected = normalizeCorrection(current, { lineItems: [{ description: 'Paper', quantity: '1', unitPrice: '5', amount: '5', source: emptySource }] });
    assert.deepEqual(corrected.lineItems[0].source, source);
  }
  const added = normalizeCorrection(current, { lineItems: [{ description: 'Paper', quantity: '1', unitPrice: '5', amount: '5' }, { description: 'Ink', quantity: '1', unitPrice: '2', amount: '2' }] });
  assert.deepEqual(added.lineItems[0].source, source);
  assert.equal(Object.hasOwn(added.lineItems[1], 'source'), false);
  assert.throws(() => normalizeCorrection(current, { lineItems: [{ description: 'Ink', source: { page: 999 } }] }), /provenance is read-only/);
});

test('deleting a line item keeps surviving provenance with its record', () => {
  const current = { lineItems: [
    { description: 'Paper', quantity: '1', unitPrice: '5', amount: '5', source: { sheet: 'January', row: 4 } },
    { description: 'Ink', quantity: '2', unitPrice: '3', amount: '6', source: { sheet: 'January', row: 5 } },
  ] };
  const corrected = normalizeCorrection(current, { lineItems: [{ description: 'Ink', quantity: '2', unitPrice: '3', amount: '6' }] });
  assert.equal(corrected.lineItems.length, 1);
  assert.deepEqual(corrected.lineItems[0].source, { sheet: 'January', row: 5 });
});

test('an inserted duplicate line cannot take provenance from the existing line', () => {
  const source = { sheet: 'January', row: 4 };
  const existing = { description: 'Paper', quantity: '1', unitPrice: '5', amount: '5', source };
  const corrected = normalizeCorrection({ lineItems: [existing] }, { lineItems: [
    { description: 'Paper', quantity: '1', unitPrice: '5', amount: '5' },
    { ...existing },
  ] });
  assert.equal(Object.hasOwn(corrected.lineItems[0], 'source'), false);
  assert.deepEqual(corrected.lineItems[1].source, source);
});

test('summarizes validation severity and exposes the four review states', () => {
  assert.deepEqual([...reviewStatuses].sort(), ['in_review', 'needs_attention', 'pending', 'reviewed']);
  const summary = validationSummary([{ results: [{ severity: 'error' }, { severity: 'warning' }, { severity: 'info' }] }]);
  assert.deepEqual(summary, { total: 3, errors: 1, warnings: 1, info: 1, canReview: false });
});
