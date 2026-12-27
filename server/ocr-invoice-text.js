const financialLabel = '(?:sub[ \\t]*total|net[ \\t]+amount|(?:gst|vat|tax)(?:[ \\t]+at[ \\t]+\\d+(?:\\.\\d+)?%)?|grand[ \\t]+total|invoice[ \\t]+total|total(?:[ \\t]+due)?|amount[ \\t]+due|balance[ \\t]+due)';
const leadingNoise = new RegExp('^[ \\t:;§¢"=|.\\d-]+(?=(?:' + financialLabel + '|subtota[il1]|tota[il1]|[g6][s5]t|[il1]nvo[il1]ce)\\b)', 'i');
const financialLine = new RegExp('^' + financialLabel + '\\b', 'i');

/** Build a parsing view. The stored OCR text remains unchanged. */
export function normalizeOcrInvoiceText(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n').map((line) => line.replace(/[\t ]+/g, ' ').trim());
  const normalized = [];
  let afterBillTo = false;
  for (let line of lines) {
    if (!line) continue;
    // OCR can join the masthead, invoice metadata and address lines.
    line = line.replace(/\s+(?=(?:TAX INVOICE|INVOICE (?:no\.?|number|date)\b)\b)/gi, '\n');
    for (let part of line.split('\n')) {
      part = part.trim()
        .replace(leadingNoise, '')
        .replace(/^bill[ \t]*to\b\s*[:.]?\s*[:.i;]*$/i, 'BILL TO')
        .replace(/^b[il1]ll[ \t]*to\b\s*[:.]?\s*[:.i;]*$/i, 'BILL TO')
        .replace(/^billed[ \t]*to\b\s*[:.]?\s*[:.i;]*$/i, 'BILLED TO')
        .replace(/^[il1]nvo[il1]ce\b/i, 'Invoice')
        .replace(/^subtota[il1]\b/i, 'Subtotal')
        .replace(/^[g6][s5]t\b/i, 'GST')
        .replace(/^tota[il1]\b/i, 'Total');
      if (financialLine.test(part)) {
        // An isolated token after a complete two-decimal amount is OCR noise.
        part = part.replace(/(\d[\d,]*\.\d{2})\s+[\d§:;|.]$/, '$1');
      }
      if (afterBillTo) part = part.replace(/\s+[:;|]\s*[a-z]?$/i, '');
      normalized.push(part);
      afterBillTo = /^(?:bill(?:ed)?[ \t]*to|invoice to|sold to)\s*[:.]?$/i.test(part);
    }
  }
  const joined = [];
  for (let index = 0; index < normalized.length; index++) {
    const line = normalized[index];
    const next = normalized[index + 1];
    const metadataLabel = /^(?:invoice (?:no\.?|number|date)|subtotal|(?:gst|vat|tax)(?: at \d+(?:\.\d+)?%)?)\s*[:#]?$/i.test(line);
    const valueLine = next && /^(?:[A-Z]{2,12}-\d{4}[.-]\d{3,8}|\d{1,2} [a-z]+ \d{4}|[₹¥£€$]?\s*\d[\d,.]*)$/i.test(next);
    if (metadataLabel && valueLine) { joined.push(`${line} ${next}`); index++; }
    else joined.push(line);
  }
  return joined.join('\n').replace(
    /^(\s*(?:invoice|inv)\s+(?:no\.?|number|#)\s*[:#-]?\s*)([A-Z]{2,12}-\d{4})\.(\d{3,8})\s*$/gim,
    '$1$2-$3',
  );
}

/** Read only complete numeric columns; retain uncertain OCR descriptions. */
export function extractOcrLineItems(text) {
  const lines = String(text).split('\n');
  const header = lines.findIndex((line) => /description|item/i.test(line) && /qty|quantity/i.test(line) && /price|rate/i.test(line) && /amount|total/i.test(line));
  if (header < 0) return { items: [], uncertainFields: [] };
  const items = [];
  const uncertainFields = [];
  const separator = '(?:[.:;=|\\[\\]]+\\s*)?';
  const amount = '(?:[₹¥£€$]\\s*)?(\\d[\\d,]*\\.\\d{2})';
  const row = new RegExp('^(?:\\d+[.)]?\\s+)?(.+?)\\s+(\\d+(?:\\.\\d+)?)\\s+' + separator + amount + '\\s+' + separator + amount + '(?:\\s*[:;|.])?$', 'i');
  for (let position = header + 1; position < lines.length; position++) {
    let line = lines[position];
    if (/^(?:subtotal|sub total|tax|gst|vat|grand total|total|amount due|invoice total)\b/i.test(line)) break;
    let match = line.match(row);
    if (!match && /^\d+[.)]?\s+/.test(line)) {
      for (let offset = 1; offset <= 2; offset++) {
        const continuation = lines[position + offset];
        if (!continuation || /^\d+[.)]?\s+[\p{L}]|^(?:subtotal|tax|gst|vat|total|payment)\b/iu.test(continuation)) break;
        const combined = `${line} ${continuation}`;
        match = combined.match(row);
        if (match) { line = combined; position += offset; break; }
        line = combined;
      }
    }
    if (!match) {
      if (/^\d+[.)]?\s+/.test(line)) uncertainFields.push('lineItems');
      continue;
    }
    const [, description, quantity, unitPrice, lineAmount] = match;
    const index = items.length;
    items.push({
      description: description.replace(/(?:\s+(?:[=:;|\[\]]+|[a-z]:))+$/i, '').trim(),
      quantity, unitPrice, amount: lineAmount,
    });
    // OCR descriptions can contain substitutions that cannot be resolved
    // from arithmetic. Keep the observed text and request review.
    uncertainFields.push(`lineItems.${index}.description`);
    if (Math.abs(Number(quantity) * Number(unitPrice.replace(/,/g, '')) - Number(lineAmount.replace(/,/g, ''))) > 0.02) {
      uncertainFields.push(`lineItems.${index}.amount`);
    }
  }
  return { items, uncertainFields: [...new Set(uncertainFields)] };
}
