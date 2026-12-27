import crypto from 'node:crypto';
import { normalizeIdentityText, numericValue } from './normalization.js';
import { currencyRoundingTolerance } from './financial.js';
import { invoiceRecords } from './duplicates.js';

const textValue = normalizeIdentityText;
const hasValue = (value) => value != null && value !== '';

function recordRef(record) {
  return { ref: record.ref, documentId: record.documentId, invoiceIndex: record.invoiceIndex, filename: record.filename, documentType: record.documentType, source: record.source };
}

function comparisonField(field, leftValue, rightValue, tolerance) {
  if (!hasValue(leftValue) || !hasValue(rightValue)) {
    return { field, status: 'missing', severity: 'info', leftValue: leftValue ?? null, rightValue: rightValue ?? null, explanation: `Cannot compare ${field} because it is missing from ${!hasValue(leftValue) && !hasValue(rightValue) ? 'both records' : !hasValue(leftValue) ? 'the reference record' : 'the compared record'}.` };
  }
  const numeric = ['subtotal', 'tax', 'total'].includes(field);
  const equal = numeric
    ? numericValue(leftValue) !== null && numericValue(rightValue) !== null && Math.abs(numericValue(leftValue) - numericValue(rightValue)) <= tolerance + 1e-9
    : textValue(leftValue) === textValue(rightValue);
  return {
    field, status: equal ? 'match' : 'conflict', severity: equal ? 'info' : (['invoiceNumber', 'supplierName', 'currency', 'total'].includes(field) ? 'error' : 'warning'),
    leftValue, rightValue,
    explanation: equal ? `${field} matches across the records.` : `${field} differs between the records.`,
  };
}

function lineItemField(leftItems = [], rightItems = [], tolerance = 0.02) {
  if (!leftItems.length && !rightItems.length) return null;
  const normalizeItems = (items) => items.map((item) => ({
    description: item?.description ?? null, amount: item?.amount ?? null,
    key: textValue(item?.description), source: item?.source ?? null,
  }));
  const left = normalizeItems(leftItems); const right = normalizeItems(rightItems);
  const used = new Set(); const differences = [];
  for (const leftItem of left) {
    const candidates = right.map((item, index) => ({ item, index })).filter(({ item, index }) => !used.has(index) && leftItem.key && item.key === leftItem.key);
    if (candidates.length !== 1) {
      differences.push({ description: leftItem.description, status: candidates.length > 1 ? 'ambiguous' : 'missing', leftAmount: leftItem.amount, rightAmount: null, source: leftItem.source });
      continue;
    }
    const [{ item, index }] = candidates;
    used.add(index);
    const leftAmount = numericValue(leftItem.amount); const rightAmount = numericValue(item.amount);
    if (leftAmount === null || rightAmount === null) differences.push({ description: leftItem.description, status: 'missing', leftAmount: leftItem.amount, rightAmount: item.amount, source: leftItem.source });
    else if (Math.abs(leftAmount - rightAmount) > tolerance + 1e-9) differences.push({ description: leftItem.description, status: 'conflict', leftAmount: leftItem.amount, rightAmount: item.amount, source: leftItem.source });
  }
  for (const [index, item] of right.entries()) if (!used.has(index)) differences.push({ description: item.description, status: 'missing', leftAmount: null, rightAmount: item.amount, source: item.source });
  const status = differences.length ? (differences.some((item) => item.status === 'conflict' || item.status === 'ambiguous') ? 'conflict' : 'missing') : 'match';
  return { field: 'lineItems', status, severity: status === 'conflict' ? 'warning' : status === 'missing' ? 'info' : 'info', leftValue: leftItems.length, rightValue: rightItems.length, differences, explanation: status === 'match' ? 'Line-item descriptions and amounts match.' : 'Line items include missing, ambiguous, or conflicting descriptions and amounts.' };
}

function matchReason(left, right, tolerance) {
  const a = left.invoice; const b = right.invoice;
  const leftNumber = textValue(a.invoiceNumber); const rightNumber = textValue(b.invoiceNumber);
  const leftSupplier = textValue(a.supplierName); const rightSupplier = textValue(b.supplierName);
  if (leftNumber && rightNumber && leftNumber === rightNumber) {
    if (leftSupplier && rightSupplier && leftSupplier !== rightSupplier) return { kind: 'ambiguous', reason: 'Invoice numbers match but supplier names conflict.' };
    if (leftSupplier && rightSupplier) return { kind: 'match', reason: 'invoice number and supplier' };
    return { kind: 'ambiguous', reason: 'Invoice numbers match but supplier identity is missing on one or both records.' };
  }
  if (leftNumber && rightNumber) return null;
  const sameSupplier = leftSupplier && rightSupplier && leftSupplier === rightSupplier;
  const sameDate = textValue(a.invoiceDate) && textValue(a.invoiceDate) === textValue(b.invoiceDate);
  const sameCurrency = textValue(a.currency) && textValue(a.currency) === textValue(b.currency);
  const leftTotal = numericValue(a.total); const rightTotal = numericValue(b.total);
  const sameTotal = leftTotal !== null && rightTotal !== null && Math.abs(leftTotal - rightTotal) <= tolerance + 1e-9;
  const sameCustomer = !hasValue(a.customerName) || !hasValue(b.customerName) || textValue(a.customerName) === textValue(b.customerName);
  if (sameSupplier && sameDate && sameCurrency && sameTotal && sameCustomer) return { kind: 'match', reason: 'unique fallback: supplier, date, currency, and total' };
  return null;
}

function evaluatePair(left, right, roundingTolerance, matchingStrategy) {
  const tolerance = currencyRoundingTolerance(left.invoice.currency || right.invoice.currency, roundingTolerance);
  const fields = ['invoiceNumber', 'supplierName', 'customerName', 'invoiceDate', 'currency', 'subtotal', 'tax', 'total']
    .map((field) => comparisonField(field, left.invoice[field], right.invoice[field], tolerance));
  const items = lineItemField(left.invoice.lineItems, right.invoice.lineItems, tolerance);
  if (items) fields.push(items);
  const severity = fields.some((item) => item.severity === 'error') ? 'error' : fields.some((item) => item.severity === 'warning') ? 'warning' : 'info';
  return { left: recordRef(left), right: recordRef(right), matchingStrategy, fields, severity, explanation: fields.some((item) => item.status === 'conflict') ? 'Matched records contain field conflicts that should be reviewed.' : fields.some((item) => item.status === 'missing') ? 'Records matched, but some fields are missing on one or both sides.' : 'Compared fields match.' };
}

/** Compare invoice records without depending on file extraction or persistence. */
export function createComparison({ type, leftDocuments, rightDocuments, roundingTolerance = null, maxRecords = 100 }) {
  if (!['pdf-pdf', 'pdf-spreadsheet'].includes(type)) throw new Error('Unsupported comparison type.');
  const left = invoiceRecords(leftDocuments || []); const right = invoiceRecords(rightDocuments || []);
  if (!left.length || !right.length) throw new Error('Both comparison sources must contain at least one extracted invoice record.');
  if (left.length + right.length > maxRecords) throw new Error(`Comparison exceeds the ${maxRecords} invoice-record limit.`);
  const candidates = left.map((record) => right.map((other) => ({ other, match: matchReason(record, other, currencyRoundingTolerance(record.invoice.currency || other.invoice.currency, roundingTolerance)) })).filter((item) => item.match));
  const reverseCounts = new Map();
  for (const candidateList of candidates) for (const candidate of candidateList) reverseCounts.set(candidate.other.ref, (reverseCounts.get(candidate.other.ref) || 0) + 1);
  const matchedRecords = []; const ambiguousMatches = []; const matchedLeft = new Set(); const matchedRight = new Set();
  for (const [index, candidateList] of candidates.entries()) {
    const record = left[index];
    if (!candidateList.length) continue;
    if (candidateList.length !== 1 || reverseCounts.get(candidateList[0].other.ref) !== 1 || candidateList[0].match.kind === 'ambiguous') {
      const identityUncertain = candidateList.some((item) => item.match.kind === 'ambiguous');
      ambiguousMatches.push({ severity: 'warning', left: recordRef(record), candidates: candidateList.map((item) => recordRef(item.other)), explanation: identityUncertain ? candidateList.map((item) => item.match.reason).join(' ') : 'More than one record satisfies the documented match keys; no arbitrary match was selected.' });
      continue;
    }
    const candidate = candidateList[0];
    matchedLeft.add(record.ref); matchedRight.add(candidate.other.ref);
    matchedRecords.push(evaluatePair(record, candidate.other, roundingTolerance, candidate.match.reason));
  }
  const unmatchedRecords = [
    ...left.filter((record) => !matchedLeft.has(record.ref) && !ambiguousMatches.some((item) => item.left.ref === record.ref)).map((record) => ({ side: 'left', severity: 'info', record: recordRef(record), explanation: 'No unambiguous matching record was found on the right.' })),
    ...right.filter((record) => !matchedRight.has(record.ref) && !ambiguousMatches.some((item) => item.candidates.some((candidate) => candidate.ref === record.ref))).map((record) => ({ side: 'right', severity: 'info', record: recordRef(record), explanation: 'No unambiguous matching record was found on the left.' })),
  ];
  const severity = matchedRecords.some((record) => record.severity === 'error') ? 'error' : matchedRecords.some((record) => record.severity === 'warning') || ambiguousMatches.length ? 'warning' : 'info';
  return {
    id: crypto.randomUUID(), type, createdAt: new Date().toISOString(), severity,
    sourceDocuments: [...leftDocuments, ...rightDocuments].map((doc) => ({ documentId: doc.id, filename: doc.filename, type: doc.documentType || (doc.filename?.toLowerCase().endsWith('.pdf') ? 'pdf' : 'spreadsheet') })),
    matchingStrategy: 'Prefer normalized invoice number plus supplier (supplier comparison ignores casing and repeated whitespace only). Invoice number alone never establishes identity. If an invoice number is missing on either side, use a unique supplier + date + currency + total match, with customer agreement when both are available. Missing/conflicting supplier identity or non-unique candidates are reported as ambiguous.',
    matchedRecords, unmatchedRecords, ambiguousMatches,
    summary: { matched: matchedRecords.length, unmatched: unmatchedRecords.length, ambiguous: ambiguousMatches.length, conflicts: matchedRecords.filter((record) => record.fields.some((field) => field.status === 'conflict')).length },
  };
}
