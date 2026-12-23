const amount = (value) => {
  if (value == null || value === '') return null;
  const parsed = Number(String(value).replace(/,/g, '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
};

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
  if (total !== null && subtotal !== null && invoice.lineItems?.length) {
    const lineSum = invoice.lineItems.reduce((sum, line) => sum + (amount(line.amount) ?? 0), 0);
    if (lineSum > 0 && Math.abs(lineSum - subtotal) > 0.02) issues.push({ code: 'line_items_mismatch', field: 'lineItems', severity: 'warning', message: `Line item sum (${lineSum.toFixed(2)}) does not match subtotal (${subtotal.toFixed(2)}).` });
  }
  if (invoice.invoiceNumber && invoice.supplierName) {
    const duplicate = documents.find((doc) => doc.id !== ownId && doc.invoice?.invoiceNumber?.toLowerCase() === invoice.invoiceNumber.toLowerCase() && doc.invoice?.supplierName?.toLowerCase() === invoice.supplierName.toLowerCase());
    if (duplicate) issues.push({ code: 'possible_duplicate', field: 'invoiceNumber', severity: 'warning', message: `Possible duplicate of ${duplicate.filename}.` });
  }
  if (invoice.invoiceNumber) {
    for (const other of documents.filter((doc) => doc.id !== ownId && doc.invoice?.invoiceNumber?.toLowerCase() === invoice.invoiceNumber.toLowerCase())) {
      for (const field of ['invoiceDate', 'supplierName', 'subtotal', 'tax', 'total', 'currency']) {
        const left = invoice[field]; const right = other.invoice?.[field];
        if (left != null && right != null && String(left).trim().toLowerCase() !== String(right).trim().toLowerCase()) {
          issues.push({ code: 'cross_document_mismatch', field, severity: 'warning', message: `${field} differs from ${other.filename} for invoice ${invoice.invoiceNumber}.` });
        }
      }
    }
  }
  if (invoice.invoiceDate && Number.isNaN(Date.parse(invoice.invoiceDate))) {
    issues.push({ code: 'invalid_date', field: 'invoiceDate', severity: 'warning', message: 'Invoice date could not be recognized as a valid date.' });
  }
  return issues;
}
