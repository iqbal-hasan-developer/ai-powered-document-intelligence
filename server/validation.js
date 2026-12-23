import { numericValue } from './normalization.js';

const amount = numericValue;

export function validateInvoice(invoice, documents = [], ownId = null) {
  const issues = [];
  for (const key of ['invoiceNumber', 'invoiceDate', 'supplierName', 'total', 'currency']) {
    if (!invoice[key]) issues.push({ code: 'missing_field', field: key, severity: 'warning', message: `Missing ${key}. Review the source document.` });
  }
  const subtotal = amount(invoice.subtotal);
  const tax = amount(invoice.tax);
  const total = amount(invoice.total);
  for (const field of ['subtotal', 'tax', 'total']) {
    if (invoice[field] != null && invoice[field] !== '' && amount(invoice[field]) === null) {
      issues.push({ code: 'invalid_numeric', field, severity: 'error', message: `${field} is not a valid numeric amount.` });
    }
  }
  if (subtotal !== null && tax !== null && total !== null && Math.abs(subtotal + tax - total) > 0.02) {
    issues.push({ code: 'amount_mismatch', field: 'total', severity: 'error', message: `Subtotal + tax (${(subtotal + tax).toFixed(2)}) does not match total (${total.toFixed(2)}).` });
  }
  if (invoice.lineItems?.length) {
    for (const [index, line] of invoice.lineItems.entries()) {
      for (const field of ['quantity', 'unitPrice', 'amount']) {
        if (line[field] != null && line[field] !== '' && amount(line[field]) === null) issues.push({ code: 'invalid_numeric', field: `lineItems.${index}.${field}`, severity: 'error', message: `Line item ${index + 1} ${field} is not a valid number.` });
      }
      const quantity = amount(line.quantity); const unitPrice = amount(line.unitPrice); const lineAmount = amount(line.amount);
      if (quantity !== null && unitPrice !== null && lineAmount !== null && Math.abs(quantity * unitPrice - lineAmount) > 0.02) {
        issues.push({ code: 'line_amount_mismatch', field: `lineItems.${index}.amount`, severity: 'warning', message: `Line item ${index + 1} quantity × unit price does not match amount.` });
      }
    }
    const lineAmounts = invoice.lineItems.map((line) => amount(line.amount));
    if (subtotal !== null && lineAmounts.length && lineAmounts.every((value) => value !== null)) {
      const lineSum = lineAmounts.reduce((sum, value) => sum + value, 0);
      if (Math.abs(lineSum - subtotal) > 0.02) issues.push({ code: 'line_items_mismatch', field: 'lineItems', severity: 'warning', message: `Line item sum (${lineSum.toFixed(2)}) does not match subtotal (${subtotal.toFixed(2)}).` });
    }
  }
  const otherInvoices = documents.filter((doc) => doc.id !== ownId).flatMap((doc) => (Array.isArray(doc.invoices) && doc.invoices.length ? doc.invoices : [doc.invoice]).filter(Boolean).map((record) => ({ ...record, filename: doc.filename })));
  if (invoice.invoiceNumber && invoice.supplierName) {
    const duplicate = otherInvoices.find((other) => other.invoiceNumber?.toLowerCase() === invoice.invoiceNumber.toLowerCase() && other.supplierName?.toLowerCase() === invoice.supplierName.toLowerCase());
    if (duplicate) issues.push({ code: 'possible_duplicate', field: 'invoiceNumber', severity: 'warning', message: `Possible duplicate of ${duplicate.filename}.` });
  }
  if (invoice.invoiceNumber) {
    for (const other of otherInvoices.filter((record) => record.invoiceNumber?.toLowerCase() === invoice.invoiceNumber.toLowerCase())) {
      for (const field of ['invoiceDate', 'supplierName', 'subtotal', 'tax', 'total', 'currency']) {
        const left = invoice[field]; const right = other[field];
        if (left != null && right != null && String(left).trim().toLowerCase() !== String(right).trim().toLowerCase()) {
          issues.push({ code: 'cross_document_mismatch', field, severity: 'warning', message: `${field} differs from ${other.filename} for invoice ${invoice.invoiceNumber}.` });
        }
      }
    }
  }
  if (invoice.invoiceDate && Number.isNaN(Date.parse(invoice.invoiceDate))) {
    issues.push({ code: 'invalid_date', field: 'invoiceDate', severity: 'warning', message: 'Invoice date could not be recognized as a valid date.' });
  }
  for (const field of invoice.uncertainFields || []) issues.push({ code: 'uncertain_extraction', field, severity: 'warning', message: `${field} was marked uncertain by the extraction model; verify it against the source.` });
  return issues;
}
