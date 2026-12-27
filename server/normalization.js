export function decimalString(value) {
  if (value == null || value === '') return null;
  let input = String(value).trim().replace(/^(?:INR|USD|GBP|EUR|JPY)\s*/i, '').replace(/[\s$£€¥₹]/g, '');
  let negative = false;
  if (/^\(.*\)$/.test(input)) { negative = true; input = input.slice(1, -1); }
  if (input.startsWith('-')) { negative = true; input = input.slice(1); }
  else if (input.startsWith('+')) input = input.slice(1);
  if (input.includes(',') && input.includes('.')) {
    if (input.lastIndexOf(',') > input.lastIndexOf('.')) input = input.replace(/\./g, '').replace(',', '.');
    else input = input.replace(/,/g, '');
  } else if (input.includes(',')) {
    if (/^[1-9]\d{0,2}(?:,\d{3})+$/.test(input)) input = input.replace(/,/g, '');
    else input = input.replace(',', '.');
  }
  if (!/^\d+(?:\.\d+)?$/.test(input)) return null;
  let [whole, fraction = ''] = input.split('.');
  whole = whole.replace(/^0+(?=\d)/, '');
  fraction = fraction.replace(/0+$/, '');
  fraction = fraction.padEnd(2, '0');
  return `${negative && Number(whole) + Number(fraction) !== 0 ? '-' : ''}${whole}.${fraction}`;
}

export function numericValue(value) {
  const normalized = decimalString(value);
  if (normalized == null) return null;
  const number = Number(normalized);
  return Number.isFinite(number) ? number : null;
}

/** Conservative identity normalization: case and repeated whitespace only. */
export function normalizeIdentityText(value) {
  return String(value ?? '').normalize('NFC').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
}

export function normalizeDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const input = String(value ?? '').trim();
  if (!input) return null;
  const named = input.match(/^(\d{1,2})[ \t]+(January|February|March|April|May|June|July|August|September|October|November|December)[ \t]+(\d{4})$/i);
  if (named) {
    const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
    return validDate(Number(named[3]), months.indexOf(named[2].toLowerCase()) + 1, Number(named[1]));
  }
  const iso = input.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (iso) return validDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const slash = input.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (slash) {
    let [first, second, year] = slash.slice(1).map(Number);
    if (year < 100) year += 2000;
    const month = first > 12 && second <= 12 ? second : first;
    const day = first > 12 && second <= 12 ? first : second;
    return validDate(year, month, day);
  }
  const timestamp = Date.parse(input);
  return Number.isNaN(timestamp) ? null : new Date(timestamp).toISOString().slice(0, 10);
}

function validDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : null;
}
