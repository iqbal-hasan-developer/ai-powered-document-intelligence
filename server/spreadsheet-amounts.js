import { decimalString } from './normalization.js';
import { currencyPrecision } from './financial.js';

const rawValue = (cell) => cell && typeof cell === 'object' ? cell.value : cell;
const address = (cell) => cell && typeof cell === 'object' ? cell.address ?? null : null;
const reference = (value) => String(value ?? '').replace(/\$/g, '').toUpperCase();

// Only recognize a direct product of the two cells on this row. No formula
// is executed. Cached numeric results remain authoritative.
export function amountCellInfo(cell, quantityCell, priceCell) {
  const object = cell && typeof cell === 'object' ? cell : null;
  const formula = object?.formula ?? null;
  const value = rawValue(cell);
  const numeric = decimalString(value);
  const info = { cell: address(cell), state: 'blank' };
  if (formula != null) {
    const product = String(formula).match(/^\s*(\$?[A-Z]+\$?\d+)\s*\*\s*(\$?[A-Z]+\$?\d+)\s*$/i);
    const refs = [address(quantityCell), address(priceCell)].map(reference);
    const supported = product && refs.every(Boolean) && [product[1], product[2]].map(reference).every((ref) => refs.includes(ref)) && refs[0] !== refs[1];
    info.formula = String(formula);
    if (object.error || (object.type === 'e' && value != null) || (value != null && numeric == null)) info.state = 'invalid_formula';
    else if (!supported) info.state = 'unsupported_formula';
    else info.state = numeric == null ? 'formula_uncached' : 'formula_cached';
  } else if (object?.error || object?.type === 'e') info.state = 'invalid_value';
  else if (value != null && String(value).trim() !== '') info.state = numeric == null ? 'invalid_value' : 'value';
  return info;
}

function decimalParts(value) {
  const normalized = decimalString(value);
  if (normalized == null) return null;
  const negative = normalized.startsWith('-');
  const [whole, fraction] = normalized.replace(/^-/, '').split('.');
  return { digits: BigInt(whole + fraction) * (negative ? -1n : 1n), scale: fraction.length };
}

export function calculatedLineAmount(quantity, price, currency) {
  const a = decimalParts(quantity);
  const b = decimalParts(price);
  if (!a || !b) return null;
  const precision = currencyPrecision(currency);
  let product = a.digits * b.digits;
  const negative = product < 0n;
  if (negative) product = -product;
  const shift = a.scale + b.scale - precision;
  if (shift > 0) {
    const divisor = 10n ** BigInt(shift);
    product = (product + divisor / 2n) / divisor;
  } else if (shift < 0) product *= 10n ** BigInt(-shift);
  const digits = product.toString().padStart(precision + 1, '0');
  const formatted = precision ? digits.slice(0, -precision) + '.' + digits.slice(-precision) : digits;
  return (negative && product !== 0n ? '-' : '') + formatted;
}

export function resolveSpreadsheetAmount(item, currency) {
  const info = item.source?.amount;
  const amount = decimalString(item.amount);
  const quantity = decimalString(item.quantity);
  const price = decimalString(item.unitPrice);
  const review = [];
  if (quantity == null) review.push('quantity');
  if (price == null) review.push('unitPrice');
  item.amount = amount;
  if (amount != null) {
    if (info) info.kind = 'extracted';
    return review;
  }
  if (quantity != null && price != null) {
    item.amount = calculatedLineAmount(quantity, price, currency);
    if (info) { info.kind = 'calculated'; info.method = 'quantity_times_unit_price'; }
  } else if (info) info.kind = 'unavailable';
  return review;
}
