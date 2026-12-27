import { normalizeIdentityText, numericValue } from './normalization.js';
import { currencyRoundingTolerance } from './financial.js';

const normalizeText = normalizeIdentityText;
const stableRef = (doc, invoiceIndex) => `${doc.id}:${invoiceIndex}`;
const numericEqual = (left, right, tolerance = 0.02) => {
  const a = numericValue(left); const b = numericValue(right);
  return a !== null && b !== null && Math.abs(a - b) <= tolerance + 1e-9;
};

export function invoiceRecords(documents = []) {
  return documents.flatMap((document) => {
    const invoices = Array.isArray(document.invoices) && document.invoices.length ? document.invoices : document.invoice ? [document.invoice] : [];
    return invoices.map((invoice, invoiceIndex) => ({
      ref: stableRef(document, invoiceIndex), documentId: document.id, invoiceIndex,
      filename: document.filename, documentType: document.documentType || (document.filename?.toLowerCase().endsWith('.pdf') ? 'pdf' : 'spreadsheet'),
      invoice, source: invoice.source || null,
    }));
  });
}

function comparePair(left, right, toleranceOverride) {
  const a = left.invoice; const b = right.invoice;
  const tolerance = currencyRoundingTolerance(a.currency || b.currency, toleranceOverride);
  const leftSupplier = normalizeText(a.supplierName); const rightSupplier = normalizeText(b.supplierName);
  const sameSupplier = leftSupplier && leftSupplier === rightSupplier;
  const sameNumber = normalizeText(a.invoiceNumber) && normalizeText(a.invoiceNumber) === normalizeText(b.invoiceNumber);
  const sameCurrency = normalizeText(a.currency) && normalizeText(a.currency) === normalizeText(b.currency);
  const sameTotal = numericEqual(a.total, b.total, tolerance);
  const conflicts = ['customerName', 'invoiceDate', 'currency', 'subtotal', 'tax', 'total'].some((field) => {
    if (!normalizeText(a[field]) || !normalizeText(b[field])) return false;
    if (['subtotal', 'tax', 'total'].includes(field)) return !numericEqual(a[field], b[field], tolerance);
    return normalizeText(a[field]) !== normalizeText(b[field]);
  });
  if (sameSupplier && sameNumber) {
    const strongEvidence = sameTotal && sameCurrency;
    const exact = strongEvidence && !conflicts;
    return { type: exact ? 'exact' : 'potential', reason: exact ? 'Supplier, invoice number, total, and currency match; available date, customer, and amount details have no conflict.' : 'Supplier and invoice number match, but total/currency evidence is incomplete or an available detail conflicts.' };
  }
  if (sameNumber) {
    if (leftSupplier && rightSupplier) return null;
    return { type: 'potential', reason: 'Invoice numbers match, but supplier identity is incomplete; this is not confirmed as an exact duplicate.' };
  }
  if ((!normalizeText(a.invoiceNumber) || !normalizeText(b.invoiceNumber)) && sameSupplier && normalizeText(a.customerName) && normalizeText(a.customerName) === normalizeText(b.customerName) && normalizeText(a.invoiceDate) && normalizeText(a.invoiceDate) === normalizeText(b.invoiceDate) && sameCurrency && sameTotal) {
    return { type: 'potential', reason: 'Supplier, customer, date, currency, and total match, but invoice-number evidence is incomplete.' };
  }
  return null;
}

export function findDuplicateInvoices(documents = [], { documentId = null, roundingTolerance = null, maxRecords = 1000 } = {}) {
  const records = invoiceRecords(documents);
  if (records.length > maxRecords) throw new Error(`Duplicate scan exceeds the ${maxRecords} invoice-record limit.`);
  const duplicates = [];
  for (let leftIndex = 0; leftIndex < records.length; leftIndex += 1) {
    const left = records[leftIndex];
    for (let rightIndex = leftIndex + 1; rightIndex < records.length; rightIndex += 1) {
      const right = records[rightIndex];
      if (documentId && left.documentId !== documentId && right.documentId !== documentId) continue;
      const result = comparePair(left, right, roundingTolerance);
      if (!result) continue;
      duplicates.push({
        type: result.type, severity: result.type === 'exact' ? 'error' : 'warning',
        explanation: result.reason, matchingStrategy: 'Exact requires supplier + invoice number + matching total + currency, with no conflicts in any available customer/date/subtotal/tax values. Incomplete evidence or conflicts on a supplier + invoice-number candidate are potential. Missing invoice numbers can only produce potential matches with supplier + customer + date + currency + total agreement. Supplier names are normalized for casing and whitespace only.',
        documents: [left, right].map(({ ref, documentId: id, invoiceIndex, filename, documentType, invoice, source }) => ({ ref, documentId: id, invoiceIndex, filename, documentType, invoiceNumber: invoice.invoiceNumber ?? null, supplierName: invoice.supplierName ?? null, invoiceDate: invoice.invoiceDate ?? null, total: invoice.total ?? null, currency: invoice.currency ?? null, source })),
      });
    }
  }
  return duplicates;
}
