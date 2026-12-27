import { normalizeDate, normalizeIdentityText, numericValue } from './normalization.js';
import { currencyPrecision, currencyRoundingTolerance, formatFinancialAmount } from './financial.js';

const amount = numericValue;
const defaultRequiredFields = ['invoiceNumber', 'supplierName', 'total'];
const exceedsTolerance = (left, right, tolerance) => Math.abs(left - right) > tolerance + 1e-9;

function sourceFor(invoice, field) {
  const lineMatch = field?.match(/^lineItems\.(\d+)\./);
  if (lineMatch) {
    const line = invoice.lineItems?.[Number(lineMatch[1])];
    if (line?.source) return { ...line.source };
  }
  const source = invoice.source;
  if (!source) return null;
  const result = {};
  for (const key of ['kind', 'page', 'pages', 'sheet', 'row', 'rows', 'headerRow']) if (source[key] != null) result[key] = source[key];
  return Object.keys(result).length ? result : null;
}

function createIssue(invoice, documentId, ruleId, severity, field, expectedValue, actualValue, explanation, extra = {}) {
  const source = extra.source ?? sourceFor(invoice, field);
  return {
    ruleId,
    code: extra.code ?? ruleId,
    severity,
    field: field ?? null,
    component: extra.component ?? (field?.startsWith('lineItems.') ? 'line_item' : 'invoice'),
    expectedValue: expectedValue ?? null,
    actualValue: actualValue ?? null,
    explanation,
    message: explanation,
    sourceDocumentId: documentId ?? null,
    source,
    ...(extra.relatedDocumentIds?.length ? { relatedDocumentIds: extra.relatedDocumentIds } : {}),
  };
}

function toleranceFor(invoice, options) {
  return currencyRoundingTolerance(invoice.currency, options.roundingTolerance);
}

function comparableInvoiceRecords(documents) {
  return documents.flatMap((doc) => (Array.isArray(doc.invoices) && doc.invoices.length ? doc.invoices : [doc.invoice]).filter(Boolean).map((invoice, index) => ({ doc, invoice, index })));
}

/** Return review findings without changing any extracted invoice value. */
export function validateInvoice(invoice, documents = [], ownId = null, options = {}) {
  const value = invoice || {};
  const issues = [];
  const documentId = options.documentId ?? ownId ?? value.source?.documentId ?? null;
  const requiredFields = Array.isArray(options.requiredFields) ? options.requiredFields : defaultRequiredFields;
  const tolerance = toleranceFor(value, options);
  const precision = currencyPrecision(value.currency);
  const add = (...args) => issues.push(createIssue(value, documentId, ...args));

  for (const field of requiredFields) {
    const fieldValue = value[field];
    if (fieldValue == null || (typeof fieldValue === 'string' && !fieldValue.trim())) {
      add('missing_required_field', 'error', field, 'non-empty value', fieldValue, `${field} is required for reliable invoice review.`, { code: 'missing_field', component: 'identity' });
    }
  }
  const hasCompleteTaxBreakdown = Array.isArray(value.taxes) && value.taxes.length > 0 && value.taxes.every((tax) => amount(tax?.amount) !== null);
  for (const field of ['invoiceDate', 'customerName', 'subtotal', 'tax', 'currency']) {
    const fieldValue = value[field];
    if (field === 'tax' && hasCompleteTaxBreakdown) continue;
    if ((fieldValue == null || fieldValue === '') && !requiredFields.includes(field)) {
      if (field === 'customerName' || field === 'subtotal' || field === 'tax' || field === 'invoiceDate' || field === 'currency') {
        add(`missing_${field}`, 'warning', field, null, null, `${field} was not extracted. Review the source if this field is applicable.`, { code: 'missing_field', component: field === 'subtotal' || field === 'tax' ? 'financial' : 'identity' });
      }
    }
  }
  if (value.invoiceDate != null && value.invoiceDate !== '' && !normalizeDate(value.invoiceDate)) {
    add('invalid_invoice_date', 'error', 'invoiceDate', 'valid calendar date', value.invoiceDate, 'Invoice date is not a valid calendar date.', { code: 'invalid_date', component: 'identity' });
  }

  const financialFields = ['subtotal', 'tax', 'total', 'discount', 'additionalCharges'];
  for (const field of financialFields) {
    const raw = value[field];
    if (raw != null && raw !== '' && amount(raw) === null) add('invalid_numeric_value', 'error', field, 'numeric amount', raw, `${field} is not a valid numeric amount.`, { code: 'invalid_numeric', component: 'financial' });
    else if (raw != null && raw !== '' && amount(raw) < 0) add('negative_financial_amount', 'warning', field, 'zero or positive amount unless this is a credit or reversal', raw, `${field} is negative. Confirm that this is an intended credit or adjustment.`, { component: 'financial' });
  }

  const taxRows = Array.isArray(value.taxes) ? value.taxes : [];
  const parsedTaxes = taxRows.map((tax) => amount(tax?.amount));
  const taxesComplete = taxRows.length > 0 && parsedTaxes.every((item) => item !== null);
  if (taxRows.some((tax) => tax?.amount != null && amount(tax.amount) === null)) {
    add('invalid_tax_component', 'error', 'taxes', 'numeric amounts for each tax component', taxRows.map((tax) => tax?.amount), 'One or more tax components are not numeric.', { component: 'financial' });
  }
  const taxTotal = taxesComplete ? parsedTaxes.reduce((sum, item) => sum + item, 0) : amount(value.tax);
  if (taxesComplete && amount(value.tax) !== null && exceedsTolerance(taxTotal, amount(value.tax), tolerance)) {
    add('tax_breakdown_mismatch', 'error', 'tax', formatFinancialAmount(taxTotal, value.currency), value.tax, `Tax components total ${formatFinancialAmount(taxTotal, value.currency)}, which does not match the tax amount ${value.tax}.`, { component: 'financial' });
  }

  const otherAdjustments = Array.isArray(value.otherAdjustments) ? value.otherAdjustments : [];
  let adjustmentsComplete = true;
  for (const [index, adjustment] of otherAdjustments.entries()) {
    if (adjustment?.amount != null && amount(adjustment.amount) === null) {
      adjustmentsComplete = false;
      add('invalid_adjustment_amount', 'error', `otherAdjustments.${index}.amount`, 'numeric amount', adjustment.amount, `Other adjustment ${index + 1} is not numeric.`, { component: 'financial' });
    }
    if (amount(adjustment?.amount) === null || !['subtotal', 'total'].includes(adjustment?.scope)) {
      adjustmentsComplete = false;
      add('adjustment_reconciliation_incomplete', 'info', `otherAdjustments.${index}`, 'amount and scope (subtotal or total)', { amount: adjustment?.amount ?? null, scope: adjustment?.scope ?? null }, `Other adjustment ${index + 1} cannot be reconciled until its amount and scope are known.`, { component: 'financial' });
    }
  }
  const scopedAdjustmentSum = (scope) => otherAdjustments.filter((item) => item?.scope === scope && amount(item?.amount) !== null).reduce((sum, item) => sum + amount(item.amount), 0);

  const lineItems = Array.isArray(value.lineItems) ? value.lineItems : [];
  for (const [index, line] of lineItems.entries()) {
    if (!line || typeof line !== 'object') {
      add('invalid_line_item', 'error', `lineItems.${index}`, 'line-item object', line, `Line item ${index + 1} is not a valid object.`, { component: 'line_item' });
      continue;
    }
    const anyValue = ['description', 'quantity', 'unitPrice', 'amount'].some((field) => line[field] != null && line[field] !== '');
    if (!anyValue) continue;
    if (line.description == null || !String(line.description).trim()) add('line_item_missing_description', 'warning', `lineItems.${index}.description`, 'description', line.description, `Line item ${index + 1} has no description.`, { component: 'line_item' });
    for (const field of ['quantity', 'unitPrice']) if (line[field] == null || line[field] === '') add(`line_item_${field}_missing`, 'info', `lineItems.${index}.${field}`, null, null, `Line item ${index + 1} has no ${field}; no value was inferred.`, { component: 'line_item' });
    for (const field of ['quantity', 'unitPrice', 'amount']) {
      if (line[field] != null && line[field] !== '' && amount(line[field]) === null) add('invalid_line_item_number', 'error', `lineItems.${index}.${field}`, 'numeric value', line[field], `Line item ${index + 1} ${field} is not numeric.`, { code: 'invalid_numeric', component: 'line_item' });
      else if (line[field] != null && line[field] !== '' && amount(line[field]) < 0) add('negative_line_item_value', 'warning', `lineItems.${index}.${field}`, 'zero or positive value unless this is a credit', line[field], `Line item ${index + 1} ${field} is negative.`, { component: 'line_item' });
    }
    const quantity = amount(line.quantity); const unitPrice = amount(line.unitPrice); const lineAmount = amount(line.amount);
    if (quantity !== null && unitPrice !== null && lineAmount !== null) {
      const expected = quantity * unitPrice;
      if (exceedsTolerance(expected, lineAmount, tolerance)) add('line_item_calculation_mismatch', 'warning', `lineItems.${index}.amount`, formatFinancialAmount(expected, value.currency), line.amount, `Line item ${index + 1}: quantity × unit price does not match amount within ${tolerance.toFixed(precision)} ${value.currency || 'currency units'}.`, { code: 'line_amount_mismatch', component: 'line_item' });
    } else if (line.amount == null || line.amount === '') {
      add('line_item_amount_missing', 'info', `lineItems.${index}.amount`, null, null, `Line item ${index + 1} cannot be reconciled because its amount is missing. No value was inferred.`, { component: 'line_item' });
    }
  }

  const subtotal = amount(value.subtotal);
  const lineAmounts = lineItems.map((line) => amount(line?.amount));
  const completeLineAmounts = lineItems.length > 0 && lineAmounts.every((item) => item !== null);
  const discount = value.discount == null || value.discount === '' ? 0 : amount(value.discount);
  const charges = value.additionalCharges == null || value.additionalCharges === '' ? 0 : amount(value.additionalCharges);
  const adjustmentsValid = discount !== null && charges !== null;
  if (subtotal !== null && completeLineAmounts && adjustmentsValid && adjustmentsComplete) {
    const lineSum = lineAmounts.reduce((sum, item) => sum + item, 0);
    const expectedSubtotal = lineSum - discount + charges + scopedAdjustmentSum('subtotal');
    if (exceedsTolerance(expectedSubtotal, subtotal, tolerance)) add('subtotal_reconciliation_mismatch', 'warning', 'subtotal', formatFinancialAmount(expectedSubtotal, value.currency), value.subtotal, `Line-item amounts adjusted by discount and additional charges total ${formatFinancialAmount(expectedSubtotal, value.currency)}, which differs from subtotal ${value.subtotal}.`, { code: 'line_items_mismatch', component: 'financial' });
  } else if (subtotal !== null && lineItems.length > 0 && !completeLineAmounts) {
    add('subtotal_reconciliation_incomplete', 'info', 'subtotal', null, value.subtotal, 'Subtotal cannot be reconciled because one or more line-item amounts are missing or invalid.', { component: 'financial' });
  } else if (subtotal !== null && lineItems.length > 0 && !adjustmentsComplete) {
    add('subtotal_reconciliation_incomplete', 'info', 'subtotal', null, value.subtotal, 'Subtotal reconciliation is incomplete because an adjustment amount or scope is unknown.', { component: 'financial' });
  }

  const total = amount(value.total);
  if (subtotal !== null && taxTotal !== null && total !== null && discount !== null && charges !== null && adjustmentsComplete) {
    const expectedTotal = subtotal + taxTotal + scopedAdjustmentSum('total');
    if (exceedsTolerance(expectedTotal, total, tolerance)) add('invoice_total_mismatch', 'error', 'total', formatFinancialAmount(expectedTotal, value.currency), value.total, `Subtotal plus tax is ${formatFinancialAmount(expectedTotal, value.currency)}, which differs from total ${value.total}.`, { code: 'amount_mismatch', component: 'financial' });
  } else if (total !== null && !adjustmentsComplete) {
    add('total_reconciliation_incomplete', 'info', 'total', null, value.total, 'Total reconciliation is incomplete because an adjustment amount or scope is unknown.', { component: 'financial' });
  } else if (total !== null && (subtotal === null || taxTotal === null)) {
    add('total_reconciliation_incomplete', 'info', 'total', null, value.total, 'Total cannot be fully reconciled because subtotal or tax information is missing. Missing tax is not assumed to be zero.', { component: 'financial' });
  }

  const records = comparableInvoiceRecords(documents).filter((record) => record.doc.id !== ownId);
  const invoiceNumber = normalizeIdentityText(value.invoiceNumber);
  const supplierName = normalizeIdentityText(value.supplierName);
  if (invoiceNumber && supplierName) {
    const matches = records.filter(({ invoice: other }) => normalizeIdentityText(other.invoiceNumber) === invoiceNumber && normalizeIdentityText(other.supplierName) === supplierName);
    for (const { doc: otherDoc } of matches) {
      add('possible_duplicate_invoice', 'warning', 'invoiceNumber', invoiceNumber, value.invoiceNumber, `Invoice number and supplier also appear in ${otherDoc.filename || 'another document'}. Review for a duplicate.`, { code: 'possible_duplicate', component: 'identity', relatedDocumentIds: [otherDoc.id] });
    }
  }
  if (invoiceNumber && supplierName) {
    for (const { doc: otherDoc, invoice: other } of records) {
      if (normalizeIdentityText(other.invoiceNumber) !== invoiceNumber || normalizeIdentityText(other.supplierName) !== supplierName) continue;
      for (const field of ['invoiceDate', 'supplierName', 'customerName', 'subtotal', 'tax', 'total', 'currency']) {
        if (field === 'supplierName') continue;
        if (value[field] == null || value[field] === '' || other[field] == null || other[field] === '') continue;
        const bothAmounts = ['subtotal', 'tax', 'total'].includes(field);
        let equal;
        if (bothAmounts) equal = amount(value[field]) !== null && amount(other[field]) !== null && !exceedsTolerance(amount(value[field]), amount(other[field]), tolerance);
        else if (field === 'invoiceDate') {
          const ownDate = normalizeDate(value[field]); const otherDate = normalizeDate(other[field]);
          equal = ownDate && otherDate ? ownDate === otherDate : normalizeIdentityText(value[field]) === normalizeIdentityText(other[field]);
        } else equal = normalizeIdentityText(value[field]) === normalizeIdentityText(other[field]);
        if (!equal) add('cross_document_conflict', 'warning', field, other[field], value[field], `${field} differs from ${otherDoc.filename || 'another document'} for invoice ${value.invoiceNumber}.`, { code: 'cross_document_mismatch', component: bothAmounts ? 'financial' : 'identity', relatedDocumentIds: [otherDoc.id] });
      }
    }
  }
  if (invoiceNumber) {
    for (const { doc: otherDoc, invoice: other } of records) {
      if (normalizeIdentityText(other.invoiceNumber) !== invoiceNumber || (supplierName && normalizeIdentityText(other.supplierName))) continue;
      add('cross_document_identity_uncertain', 'info', 'supplierName', null, value.supplierName, `Invoice number also appears in ${otherDoc.filename || 'another document'}, but supplier identity is missing. No field-level conflict was asserted.`, { component: 'identity', relatedDocumentIds: [otherDoc.id] });
    }
  }
  for (const field of value.uncertainFields || []) add('uncertain_extraction', 'warning', field, null, null, `${field} was marked uncertain by extraction and should be checked against the source.`, { component: 'extraction' });
  return issues;
}
